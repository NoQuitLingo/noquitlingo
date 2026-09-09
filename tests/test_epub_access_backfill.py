from __future__ import annotations

import asyncio
import json
import threading
from zipfile import ZIP_DEFLATED, ZipFile

import pytest

from app.services.content.reading import epub_access_backfill
from app.services.content_providers.epub.artifact import (
    build_parsed_epub_artifact,
    compute_source_item_id,
    compute_source_sha256,
)
from app.services.content_providers.epub.artifact_store import (
    EpubArtifactAccessBackfillResult,
    FilesystemEpubArtifactStore,
)
from app.services.content_providers.epub.package_reader import read_epub_package
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)


class _FakeStore:
    def __init__(self, *, existing=(), publication_available=True) -> None:
        self.root = "/fake/epub-artifacts"
        self.existing = set(existing)
        self.publication_available = publication_available

    def access_sidecar_is_current(self, artifact_key: str) -> bool:
        return artifact_key in self.existing

    def can_publish_access_sidecars(self) -> bool:
        return self.publication_available


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "initial_state", ["missing", "old-schema", "bad-index", "invalid-json", "wrong-key"]
)
async def test_backfill_creates_sidecar_in_a_fresh_process(
    tmp_path, monkeypatch, initial_state
):
    source = write_epub_fixture(
        tmp_path / "book.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="Text/chapter.xhtml",
                    title="Chapter",
                    body=(
                        "<h1>Chapter</h1><p>First sentence. Second sentence. "
                        "Third sentence.</p>"
                    ),
                )
            ],
            spine_ids=["chapter"],
        ),
    )
    artifact = build_parsed_epub_artifact(
        read_epub_package(source),
        source_sha256=compute_source_sha256(source),
        source_item_id=compute_source_item_id(source),
    )
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact, publish_access=False)
    canonical_path = (
        store.root / artifact.artifact_key[:2] / f"{artifact.artifact_key}.json.gz"
    )
    canonical_bytes = canonical_path.read_bytes()
    if initial_state != "missing":
        assert store.backfill_access_sidecar(artifact.artifact_key).status == "created"
        access_path = store.access_store.access_path(artifact.artifact_key)
        with ZipFile(access_path) as archive:
            manifest = json.loads(archive.read("manifest.json"))
            index_bytes = archive.read("seek.gzidx")
        if initial_state == "old-schema":
            manifest["schema_version"] = 1
            manifest.pop("seek_index_sha256")
        elif initial_state == "bad-index":
            index_bytes = bytes([index_bytes[0] ^ 1]) + index_bytes[1:]
        elif initial_state == "wrong-key":
            manifest["artifact_key"] = "f" * 64
        with ZipFile(access_path, "w", compression=ZIP_DEFLATED) as archive:
            archive.writestr(
                "manifest.json",
                b"{"
                if initial_state == "invalid-json"
                else canonical_json_bytes(manifest),
            )
            archive.writestr("seek.gzidx", index_bytes)
    monkeypatch.setattr(
        epub_access_backfill,
        "get_default_epub_artifact_store",
        lambda: store,
    )

    summary = await epub_access_backfill.backfill_missing_epub_access_sidecars(
        [artifact.artifact_key]
    )

    assert summary == epub_access_backfill.EpubAccessSidecarBackfillSummary(
        active=1,
        created=1,
        created_bytes=summary.created_bytes,
    )
    assert summary.created_bytes > 0
    assert canonical_path.read_bytes() == canonical_bytes
    assert store.access_sidecar_is_current(artifact.artifact_key)
    # A repaired sidecar is reusable; neither pass changes canonical content.
    repeated = await epub_access_backfill.backfill_missing_epub_access_sidecars(
        [artifact.artifact_key]
    )
    assert repeated.existing == 1
    assert repeated.created == 0
    assert canonical_path.read_bytes() == canonical_bytes


@pytest.mark.asyncio
async def test_backfill_preflight_does_not_block_the_event_loop(monkeypatch):
    loop = asyncio.get_running_loop()
    loop_thread = threading.get_ident()
    entered = asyncio.Event()
    release = threading.Event()

    class Store(_FakeStore):
        def access_sidecar_is_current(self, artifact_key):
            assert threading.get_ident() != loop_thread
            loop.call_soon_threadsafe(entered.set)
            assert release.wait(3)
            return True

    monkeypatch.setattr(epub_access_backfill, "get_default_epub_artifact_store", Store)
    task = asyncio.create_task(
        epub_access_backfill.backfill_missing_epub_access_sidecars(["a" * 64])
    )
    try:
        await asyncio.wait_for(entered.wait(), 1)
        assert not task.done()
        release.set()
        summary = await asyncio.wait_for(task, 2)
        assert summary.existing == 1
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_backfill_deduplicates_and_isolates_each_missing_artifact(monkeypatch):
    keys = [character * 64 for character in "0abcdef"]
    existing_key, *missing_keys = keys
    store = _FakeStore(existing={existing_key})
    results = {
        missing_keys[0]: EpubArtifactAccessBackfillResult(
            missing_keys[0], "created", 123
        ),
        missing_keys[1]: EpubArtifactAccessBackfillResult(
            missing_keys[1], "already_present", 124
        ),
        missing_keys[2]: EpubArtifactAccessBackfillResult(
            missing_keys[2], "canonical_missing"
        ),
        missing_keys[3]: EpubArtifactAccessBackfillResult(
            missing_keys[3], "unavailable"
        ),
        missing_keys[4]: EpubArtifactAccessBackfillResult(missing_keys[4], "failed"),
    }
    worker_calls = []

    async def fake_run(func, artifact_root, artifact_key, **kwargs):
        worker_calls.append((func, artifact_root, artifact_key, kwargs))
        if artifact_key == missing_keys[5]:
            raise RuntimeError("bounded worker failed")
        return results[artifact_key]

    progress = []

    async def capture_progress(summary, artifact_key):
        progress.append((summary, artifact_key))

    monkeypatch.setattr(
        epub_access_backfill,
        "get_default_epub_artifact_store",
        lambda: store,
    )
    monkeypatch.setattr(epub_access_backfill, "run_in_fresh_process", fake_run)
    monkeypatch.setattr(
        epub_access_backfill.settings,
        "CONTENT_INDEX_EPUB_WORKER_TIMEOUT_SECONDS",
        91,
    )
    monkeypatch.setattr(
        epub_access_backfill.settings,
        "CONTENT_INDEX_EPUB_WORKER_MAX_RSS_BYTES",
        456_789,
    )

    summary = await epub_access_backfill.backfill_missing_epub_access_sidecars(
        [*keys, keys[-1]],
        on_progress=capture_progress,
    )

    assert summary == epub_access_backfill.EpubAccessSidecarBackfillSummary(
        active=7,
        existing=2,
        created=1,
        created_bytes=123,
        canonical_missing=1,
        unavailable=1,
        failed=2,
    )
    assert [call[2] for call in worker_calls] == missing_keys
    assert all(
        call[0] is epub_access_backfill._backfill_one_access_sidecar
        and call[1] == store.root
        and call[3]
        == {
            "timeout_seconds": 91,
            "max_rss_bytes": 456_789,
        }
        for call in worker_calls
    )
    assert len(progress) == len(missing_keys)
    assert progress[-1][0] == summary
    assert progress[-1][1] == missing_keys[-1]


@pytest.mark.asyncio
async def test_backfill_skips_workers_when_native_support_is_unavailable(monkeypatch):
    existing_key = "a" * 64
    missing_keys = ["b" * 64, "c" * 64]
    store = _FakeStore(
        existing={existing_key},
        publication_available=False,
    )

    async def fail_run(*_args, **_kwargs):
        raise AssertionError("native-unavailable backfill must not start workers")

    monkeypatch.setattr(
        epub_access_backfill,
        "get_default_epub_artifact_store",
        lambda: store,
    )
    monkeypatch.setattr(epub_access_backfill, "run_in_fresh_process", fail_run)

    summary = await epub_access_backfill.backfill_missing_epub_access_sidecars(
        [existing_key, *missing_keys]
    )

    assert summary == epub_access_backfill.EpubAccessSidecarBackfillSummary(
        active=3,
        existing=1,
        unavailable=2,
    )


@pytest.mark.asyncio
async def test_backfill_store_failure_remains_optional(monkeypatch):
    def fail_store():
        raise PermissionError("artifact root unavailable")

    monkeypatch.setattr(
        epub_access_backfill,
        "get_default_epub_artifact_store",
        fail_store,
    )

    summary = await epub_access_backfill.backfill_missing_epub_access_sidecars(
        ["a" * 64, "b" * 64]
    )

    assert summary == epub_access_backfill.EpubAccessSidecarBackfillSummary(
        active=2,
        failed=2,
    )
