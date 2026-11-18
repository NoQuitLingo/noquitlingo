"""Real temporary-file ownership around synthetic ASR, not native-model RAM bounds."""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import fields
import gc
import hashlib
import json
import logging
from pathlib import Path
import re
from threading import Event, get_ident
import weakref

import pytest
import pytest_asyncio

from app.services.content.audiobook import generated_transcript_preparation as module
from app.services.content.audiobook.transcript_preparation import PreparedTranscriptFile
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
    StorageError,
)
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_work import StorageWork
from app.services.core.storage_workspace import StorageWorkspaces
from app.services.core.observability import _install_log_record_factory
from app.services.transcription import TranscriptionResult, TranscriptionSegment

AUDIO = b"synthetic engine input, not a provider recording"
PRIVATE = "private-provider-diagnostic /private/native/model?token=synthetic"
ROWS = [
    (9.123456789, 1.0000000000000002, '\ufeff  café 世界 🙂\r\n\t\x00 " \\  '),
    (-0.0, -0.0, ""),
    (1e-12, 1e20, "same"),
    (1e-12, 1e20, "same"),
]


class WorkerResult(TranscriptionResult):
    def __getattribute__(self, name):
        if name in {"segments", "full_text"}:
            assert get_ident() == self.worker_thread, "whole ASR result reached asyncio"
        return super().__getattribute__(name)


class Engine:
    def __init__(self, rows=ROWS, *, block=False, fail=False):
        self.rows, self.fail = rows, fail
        self.loop_thread = get_ident()
        self.entered, self.release = Event(), Event()
        self.refs, self.errors, self.inputs = [], [], []
        if not block:
            self.release.set()

    def transcribe(self, source):
        assert get_ident() != self.loop_thread
        assert source.source_url is None
        path = source.to_local_path()
        assert path.read_bytes() == AUDIO
        self.inputs.append(path)
        result = WorkerResult(
            segments=[TranscriptionSegment(*row) for row in self.rows],
            full_text=PRIVATE,  # Must use exact timed cues, not this merged summary.
            duration=10.0,
            language="en",
        )
        result.worker_thread = get_ident()
        self.refs = [
            weakref.ref(result),
            *(weakref.ref(cue) for cue in result.segments),
        ]
        self.entered.set()
        assert self.release.wait(10), "test did not release synthetic engine"
        assert path.read_bytes() == AUDIO
        if self.fail:
            try:
                raise ValueError(PRIVATE)
            except ValueError as cause:
                error = RuntimeError(PRIVATE)
                self.errors.append(
                    error
                )  # Retain traceback deliberately, even after drain.
                raise error from cause
        return result


def canonical(rows):
    """Independent pre-streaming v1 oracle; no round trip through generated SRT."""
    return json.dumps(
        {
            "format_version": 1,
            "segments": [
                {"start_time": start, "end_time": end, "text": text}
                for start, end, text in rows
            ],
        },
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")


@pytest.fixture(autouse=True)
def production_log_records():
    # Keep the privacy regression independent of test collection order. The App
    # factory installs this implicit-exception wrapper in the real runtime.
    original = logging.getLogRecordFactory()
    _install_log_record_factory()
    try:
        yield
    finally:
        logging.setLogRecordFactory(original)


@pytest.fixture(params=[True, False], ids=["normal-gc", "paused-gc"])
def automatic_gc(request):
    was_enabled = gc.isenabled()
    if request.param:
        gc.enable()
    else:
        gc.disable()
    try:
        yield
    finally:
        if was_enabled:
            gc.enable()
        else:
            gc.disable()


@pytest_asyncio.fixture(loop_scope="function")
async def files(tmp_path):
    def no_sql():
        pytest.fail("ASR preparation must not open a database session")

    scratch = tmp_path / "scratch"
    scratch.mkdir()
    work = StorageWork(workers=1, queued=0, owned_resources=2)
    budget = DiskBudget(scratch, total_bytes=4 * 1024**2, min_free_bytes=0)
    workspaces = StorageWorkspaces(scratch / "preparation", budget, work)
    files = ManagedFiles(
        no_sql,
        ManagedStorage(FilesystemObjectStore(tmp_path / "objects")),
        work=work,
        workspaces=workspaces,
    )
    try:
        yield files
    finally:
        try:
            assert budget.used_bytes == 0
            assert not list(workspaces.root.iterdir())
            assert files.read_cache.used_bytes == 0
        finally:
            await files.aclose()
        assert not workspaces.root.exists()


@asynccontextmanager
async def audio_input(files):
    async with files.workspaces.acquire(len(AUDIO)) as workspace:
        path = workspace.root / "recording.wav"
        await files.work.run(path.write_bytes, AUDIO)
        yield path


async def entered(event):
    assert await asyncio.wait_for(asyncio.to_thread(event.wait, 10), 12)


async def cancel_twice(task):
    for _ in range(2):
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done(), "caller abandoned its running worker"


def assert_released(files, engine):
    # No forced collection: retained Future/exception frames must not own payloads.
    assert engine.refs and all(reference() is None for reference in engine.refs)
    assert files.workspaces.budget.used_bytes == 0
    assert not list(files.workspaces.root.iterdir())
    assert all(not path.exists() for path in engine.inputs)


async def accept(jobs):
    return await jobs.accept_identity(
        resource_key="a" * 64,
        user_id="alice",
        book_id="synthetic-book",
        track_index=0,
        track_id="synthetic-track",
        media_revision="b" * 64,
        source_kind="managed",
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "rows",
    [[], ROWS, [(0.000125, 0.175125, "\x00🙂世界" * 20000)]],
    ids=["empty-document", "exact-cues-and-floats", "large-unicode-cue"],
)
async def test_exact_canonical_file_is_the_only_worker_result_and_lives_until_exit(
    files, monkeypatch, automatic_gc, rows
):
    expected = canonical(rows)
    engine = Engine(rows)
    loop = asyncio.get_running_loop()
    acquire = files.workspaces.acquire
    admissions = []

    @asynccontextmanager
    async def observed_acquire(size):
        assert asyncio.get_running_loop() is loop
        assert get_ident() == engine.loop_thread
        assert type(size) is int
        admissions.append(size)
        async with acquire(size) as workspace:
            yield workspace

    async with audio_input(files) as audio:
        # The exact output reservation must fit alongside the still-owned input.
        files.workspaces.budget.total_bytes = len(AUDIO) + len(expected)
        monkeypatch.setattr(files.workspaces, "acquire", observed_acquire)
        async with module.prepare_generated_transcript(
            files, engine, audio
        ) as prepared:
            assert type(prepared) is PreparedTranscriptFile
            assert {field.name for field in fields(prepared)} == {
                "path",
                "id",
                "size_bytes",
                "segment_count",
                "format_version",
            }
            assert prepared.path.read_bytes() == expected
            assert prepared.id == hashlib.sha256(expected).hexdigest()
            assert prepared.size_bytes == len(expected)
            assert prepared.segment_count == len(rows)
            assert prepared.format_version == 1
            assert admissions == [len(expected)]
            assert all(reference() is None for reference in engine.refs)
            assert files.read_cache.used_bytes == 0  # Not a native-model RAM claim.
            await asyncio.sleep(0)
            assert prepared.path.exists() and audio.exists()
            assert files.workspaces.budget.used_bytes == len(AUDIO) + len(expected)
            assert list(prepared.path.parent.iterdir()) == [prepared.path]
        assert not prepared.path.exists() and not prepared.path.parent.exists()
        assert audio.read_bytes() == AUDIO
        assert files.workspaces.budget.used_bytes == len(AUDIO)
    assert_released(files, engine)


@pytest.mark.asyncio
async def test_repeated_cancellation_retains_input_output_and_domain_slot_through_drain(
    files, audiobook_transcription_service, monkeypatch, automatic_gc
):
    jobs = audiobook_transcription_service
    accepted = await accept(jobs)
    engine = Engine(block=True)
    written, release_writer = Event(), Event()
    outputs = []
    write = module.write_transcript_document

    def blocked_write(*args, **kwargs):
        prepared = write(*args, **kwargs)
        outputs.append(prepared.path)
        written.set()
        assert release_writer.wait(10), "test did not release normalized writer"
        assert prepared.path.exists() and engine.inputs[0].exists()
        return prepared

    monkeypatch.setattr(module, "write_transcript_document", blocked_write)

    async def operation(assert_current):
        async with audio_input(files) as audio:
            async with module.prepare_generated_transcript(files, engine, audio):
                pytest.fail("a canceled preparation must not hand off its late output")

    task = asyncio.create_task(jobs.run_operation(accepted, operation))
    try:
        await entered(engine.entered)
        await cancel_twice(task)
        assert jobs.limiter.active_count == jobs.limiter.reserved_count == 1
        assert engine.inputs[0].read_bytes() == AUDIO
        assert files.workspaces.budget.used_bytes == len(AUDIO)
        assert all(reference() is not None for reference in engine.refs)
        engine.release.set()
        await entered(written)
        await cancel_twice(task)
        assert jobs.limiter.active_count == jobs.limiter.reserved_count == 1
        assert outputs[0].read_bytes() == canonical(ROWS)
        assert engine.inputs[0].exists()
        assert files.workspaces.budget.used_bytes == len(AUDIO) + len(canonical(ROWS))
        assert jobs.session_factory.kw["bind"].pool.checkedout() == 0
        release_writer.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 12)
        assert_released(files, engine)
        assert not outputs[0].exists()
        assert jobs.limiter.reserved_count == 0
        job = await jobs.latest("a" * 64)
        assert (job.status, job.error_code) == ("failed", "interrupted")
    finally:
        engine.release.set()
        release_writer.set()
        await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 12)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", ["capacity", "resource-slot", "mkdir", "write", "close"]
)
async def test_callback_admission_and_disk_failures_release_payload_and_owned_files(
    files, monkeypatch, automatic_gc, failure, caplog
):
    engine = Engine()
    retained = []
    closed = []
    budget = files.workspaces.budget
    async with audio_input(files) as audio:
        with monkeypatch.context() as patch:
            if failure == "capacity":
                budget.total_bytes = len(AUDIO) + len(canonical(ROWS)) - 1
            elif failure == "resource-slot":
                # The real input lease occupies the only allowed teardown slot.
                patch.setattr(files.work, "_resource_limit", 1)
            elif failure == "mkdir":
                mkdir = Path.mkdir

                def failed_mkdir(path, *args, **kwargs):
                    if path.parent == files.workspaces.root:
                        raise OSError(PRIVATE)
                    return mkdir(path, *args, **kwargs)

                patch.setattr(Path, "mkdir", failed_mkdir)
            else:
                opened = Path.open

                class FailingWriter:
                    def __init__(self, stream):
                        self.stream = stream

                    def __enter__(self):
                        self.stream.__enter__()
                        return self

                    def __exit__(self, *args):
                        result = self.stream.__exit__(*args)
                        closed.append(self.stream.closed)
                        if failure == "close":
                            raise OSError(PRIVATE)
                        return result

                    def write(self, data):
                        if failure == "write":
                            self.stream.write(data[:1])
                            raise OSError(PRIVATE)
                        return self.stream.write(data)

                def failed_open(path, mode="r", *args, **kwargs):
                    stream = opened(path, mode, *args, **kwargs)
                    if path.name == "transcript.json" and mode == "xb":
                        return FailingWriter(stream)
                    return stream

                patch.setattr(Path, "open", failed_open)
            with pytest.raises(
                StorageError if failure in {"capacity", "resource-slot"} else OSError
            ) as caught:
                async with module.prepare_generated_transcript(files, engine, audio):
                    pytest.fail("failed preparation cannot yield a candidate")
            retained.append(caught.value)
            if isinstance(caught.value, StorageError):
                assert caught.value.code == (
                    "storage.capacity_exhausted"
                    if failure == "capacity"
                    else "storage.busy"
                )
                assert caught.value.retryable
            assert all(reference() is None for reference in engine.refs)
            assert budget.used_bytes == len(AUDIO)
            entries = set(files.workspaces.root.iterdir())
            assert audio.parent in entries and len(entries) == 2
            guard = (entries - {audio.parent}).pop()
            assert re.fullmatch(r"\.exposed-[0-9a-f]{32}", guard.name)
            assert guard.is_file() and not guard.is_symlink()
            assert guard.stat().st_nlink == 1
            assert guard.read_bytes() == b"native-lifetime-unknown-v1\n"
            assert audio.read_bytes() == AUDIO
        # Freed output capacity/teardown slots are reusable while the error lives.
        async with files.workspaces.acquire(1) as probe:
            assert probe.root.exists()
        if failure in {"write", "close"}:
            assert closed == [True]
    assert retained[0].__traceback__ is not None
    assert PRIVATE not in caplog.text
    assert_released(files, engine)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "cancel", [False, True], ids=["worker-error", "cancel-then-error"]
)
async def test_retained_engine_exception_chain_releases_models_and_keeps_job_error_private(
    files, audiobook_transcription_service, automatic_gc, cancel, caplog
):
    jobs = audiobook_transcription_service
    accepted = await accept(jobs)
    engine = Engine(block=True, fail=True)

    async def operation(assert_current):
        async with audio_input(files) as audio:
            async with module.prepare_generated_transcript(files, engine, audio):
                pytest.fail("a failed engine cannot produce a candidate")

    task = asyncio.create_task(jobs.run_operation(accepted, operation))
    try:
        await entered(engine.entered)
        if cancel:
            await cancel_twice(task)
        assert jobs.limiter.active_count == 1
        assert engine.inputs[0].exists()
        engine.release.set()
        if cancel:
            with pytest.raises(asyncio.CancelledError):
                await asyncio.wait_for(task, 12)
        else:
            assert await asyncio.wait_for(task, 12) is False
        assert_released(files, engine)
        # Holding the original worker exception (and both chain links) must not
        # keep engine models alive after their workspace/domain admission retires.
        assert len(engine.errors) == 1
        error = engine.errors[0]
        assert error.__traceback__ is not None
        assert isinstance(error.__cause__, ValueError)
        # Re-raising from the cancellation drain may replace implicit context;
        # the explicit worker cause and the new hidden context must both retire.
        assert error.__context__ is not None
        assert error.__cause__.__traceback__ is not None
        assert jobs.limiter.reserved_count == 0
        job = await jobs.latest("a" * 64)
        assert (job.status, job.error_code) == (
            "failed",
            "interrupted" if cancel else "transcription_failed",
        )
        assert PRIVATE not in job.model_dump_json()
        assert PRIVATE not in caplog.text
        assert str(engine.inputs[0]) not in caplog.text
    finally:
        engine.release.set()
        await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 12)
