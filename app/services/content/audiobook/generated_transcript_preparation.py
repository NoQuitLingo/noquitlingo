"""Job-owned ASR normalization without transferring a complete result to asyncio.

The existing engine API owns its result/model memory. One bounded domain job
retains that result only in its worker, measures the canonical output, admits an
exact workspace, and emits timed text incrementally. No generated SRT is stored.
Engine-native memory/temp behavior still requires provider-specific qualification.
"""

import asyncio
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path

from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.services.content.audiobook.transcript_document import (
    iter_transcript_document_json,
)
from app.services.content.audiobook.transcript_preparation import (
    write_transcript_document,
)
from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.core.managed_storage import StorageError
from app.services.core.storage_work import drain_task
from app.services.transcription import AudioInput


def _segments(result):
    for segment in result.segments:
        yield AudiobookTranscriptSegment(
            start_time=segment.start_time, end_time=segment.end_time, text=segment.text
        )


def _transcribe(engine, audio, loop, admit):
    from app.services.usage.media import metered_transcribe_sync

    result = metered_transcribe_sync(
        engine, AudioInput.from_file(audio) if isinstance(audio, Path) else audio
    )
    # Keep exact engine times/text. This is a new generated-publication semantic,
    # not a reinterpretation of any retained imported or historical subtitle.
    size = 0
    for fragment in iter_transcript_document_json(_segments(result)):
        for start in range(0, len(fragment), 16 * 1024):
            size += len(fragment[start : start + 16 * 1024].encode("utf-8"))
    workspace = asyncio.run_coroutine_threadsafe(admit(size), loop).result()
    return write_transcript_document(
        workspace.root / "transcript.json", _segments(result), maximum=size
    )


@asynccontextmanager
async def prepare_generated_transcript(files, engine, audio_path: Path | AudioInput):
    """Drain the engine before releasing input, normalized output or job admission.

    URL AudioInputs must already be validated by their source owner. This helper
    neither fetches URLs nor claims exact audio identity for generated evidence.
    Workspace admission runs on asyncio while the ASR thread retains its result;
    it uses StorageWork's separate pool, not another task in this waiting worker's
    executor. A canceled caller must not abandon an active engine or late output.
    """
    if files.workspaces is None:
        raise StorageError("storage.workspace_unconfigured")
    async with AsyncExitStack() as owners:

        async def admit(size):
            return await owners.enter_async_context(files.workspaces.acquire(size))

        worker = asyncio.create_task(
            asyncio.to_thread(
                _transcribe, engine, audio_path, asyncio.get_running_loop(), admit
            )
        )
        try:
            try:
                prepared = await asyncio.shield(worker)
            except asyncio.CancelledError:
                try:
                    await drain_task(worker)
                except Exception as exc:
                    discard_reader_failure_frames(exc)
                raise
            yield prepared
        except BaseException as exc:
            discard_reader_failure_frames(exc)
            raise
