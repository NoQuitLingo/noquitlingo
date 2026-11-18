from collections import namedtuple
from io import BytesIO
import json
import os

import pytest

from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.content.upload.store import (
    ContentUploadEmptyError,
    ContentUploadInsufficientStorageError,
    ContentUploadStore,
    ContentUploadStoreError,
    ContentUploadTooLargeError,
    FilesystemContentUploadStore,
)


def _store(tmp_path):
    return FilesystemContentUploadStore(
        ContentResourcePaths.from_root(tmp_path / "content")
    )


def test_filesystem_adapter_satisfies_store_interface(tmp_path):
    assert isinstance(_store(tmp_path), ContentUploadStore)


def test_receive_hashes_and_adopts_staged_file(tmp_path):
    store = _store(tmp_path)

    staged = store.receive(
        BytesIO(b"valid bytes"), token="request-1", max_bytes=100, min_free_bytes=0
    )
    adopted = store.adopt_staged(staged.path, asset_id="asset-1")

    assert staged.sha256 == (
        "b7c8de6416af214421370dd8fb8b14b53611c0c4daebd5be5eb39ed47652beef"
    )
    assert staged.size_bytes == 11
    assert adopted == store.staged_path("asset-1")
    assert adopted.read_bytes() == b"valid bytes"
    assert not staged.path.exists()


@pytest.mark.parametrize(
    ("payload", "max_bytes", "error_type"),
    [
        (b"", 10, ContentUploadEmptyError),
        (b"too large", 3, ContentUploadTooLargeError),
    ],
)
def test_receive_rejects_invalid_sizes_and_cleans_partial(
    tmp_path, payload, max_bytes, error_type
):
    store = _store(tmp_path)

    with pytest.raises(error_type):
        store.receive(
            BytesIO(payload),
            token="request-1",
            max_bytes=max_bytes,
            min_free_bytes=0,
        )

    assert list(store.incoming_root.iterdir()) == []


def test_receive_rejects_when_disk_reserve_would_be_crossed(tmp_path, monkeypatch):
    store = _store(tmp_path)
    usage = namedtuple("DiskUsage", "total used free")(100, 50, 50)
    monkeypatch.setattr(
        "app.services.content.upload.store.shutil.disk_usage",
        lambda _path: usage,
    )

    with pytest.raises(ContentUploadInsufficientStorageError):
        store.receive(
            BytesIO(b"payload"),
            token="request-1",
            max_bytes=20,
            min_free_bytes=40,
        )


def test_publish_is_atomic_and_reuses_existing_hash_directory(tmp_path):
    store = _store(tmp_path)
    first = store.receive(
        BytesIO(b"book bytes"), token="request-1", max_bytes=100, min_free_bytes=0
    )
    first = first.__class__(
        path=store.adopt_staged(first.path, asset_id="asset-1"),
        sha256=first.sha256,
        size_bytes=first.size_bytes,
    )

    published = store.publish(
        first.path,
        asset_id="asset-1",
        sha256=first.sha256,
        format_name="epub",
        metadata_opf=b"<package />",
    )

    assert published.reused is False
    assert published.file_path.read_bytes() == b"book bytes"
    assert (published.file_path.parent / "metadata.opf").read_bytes() == b"<package />"
    assert not first.path.exists()
    assert store.resolve_storage_path(published.storage_rel_path) == published.file_path

    duplicate = store.receive(
        BytesIO(b"book bytes"), token="request-2", max_bytes=100, min_free_bytes=0
    )
    duplicate_path = store.adopt_staged(duplicate.path, asset_id="asset-2")
    reused = store.publish(
        duplicate_path,
        asset_id="asset-2",
        sha256=duplicate.sha256,
        format_name="epub",
        metadata_opf=b"<different />",
    )

    assert reused.reused is True
    assert reused.file_path == published.file_path
    assert published.file_path.read_bytes() == b"book bytes"
    assert not duplicate_path.exists()


def test_publish_rejects_incomplete_existing_digest_directory_without_losing_staged(
    tmp_path,
):
    store = _store(tmp_path)
    staged = store.receive(
        BytesIO(b"book bytes"), token="request-1", max_bytes=100, min_free_bytes=0
    )
    staged_path = store.adopt_staged(staged.path, asset_id="asset-1")
    target_file = store.resolve_storage_path(
        store.expected_storage_rel_path(
            sha256=staged.sha256,
            format_name="epub",
        )
    )
    target_file.parent.mkdir(parents=True)
    target_file.write_bytes(b"book bytes")

    with pytest.raises(ContentUploadStoreError):
        store.publish(
            staged_path,
            asset_id="asset-1",
            sha256=staged.sha256,
            format_name="epub",
            metadata_opf=b"<package />",
        )

    assert staged_path.read_bytes() == b"book bytes"
    assert not (target_file.parent / "metadata.opf").exists()


def test_quarantine_removed_moves_only_managed_asset_directory(tmp_path):
    store = _store(tmp_path)
    staged = store.receive(
        BytesIO(b"pdf bytes"), token="request-1", max_bytes=100, min_free_bytes=0
    )
    staged_path = store.adopt_staged(staged.path, asset_id="asset-1")
    published = store.publish(
        staged_path,
        asset_id="asset-1",
        sha256=staged.sha256,
        format_name="pdf",
        metadata_opf=b"<package />",
    )

    removed = store.quarantine_removed(published.storage_rel_path, asset_id="asset-1")

    assert removed is not None
    assert removed.is_dir()
    assert not published.file_path.exists()
    assert (removed / "content.pdf").read_bytes() == b"pdf bytes"
    store.delete_removed(removed)
    assert not removed.exists()


def test_store_rejects_unowned_paths_and_cleans_only_stale_unowned_parts(tmp_path):
    store = _store(tmp_path)
    stale = store.incoming_root / "stale.part"
    protected = store.incoming_root / "protected.part"
    fresh = store.incoming_root / "fresh.part"
    for path in (stale, protected, fresh):
        path.write_bytes(b"x")
    os.utime(stale, (100, 100))
    os.utime(protected, (100, 100))
    os.utime(fresh, (1000, 1000))

    removed = store.cleanup_stale_parts(
        stale_after_seconds=100,
        owned_asset_ids={"protected"},
        now=1000,
    )

    assert removed == 1
    assert not stale.exists()
    assert protected.exists()
    assert fresh.exists()
    with pytest.raises(ContentUploadStoreError):
        store.resolve_storage_path("../outside.pdf")


def test_resumable_session_files_append_fsync_and_truncate(tmp_path):
    store = _store(tmp_path)
    store.initialize_session(session_id="session-1", file_ids=["file-1"])

    first_offset = store.append_session_chunk(
        session_id="session-1",
        file_id="file-1",
        offset=0,
        payload=b"first",
        min_free_bytes=0,
    )
    second_offset = store.append_session_chunk(
        session_id="session-1",
        file_id="file-1",
        offset=first_offset,
        payload=b"-second",
        min_free_bytes=0,
    )

    path = store.session_file_path(session_id="session-1", file_id="file-1")
    assert first_offset == 5
    assert second_offset == 12
    assert path.read_bytes() == b"first-second"
    store.truncate_session_file(session_id="session-1", file_id="file-1", size_bytes=5)
    assert path.read_bytes() == b"first"
    assert store.session_ids() == {"session-1"}
    store.delete_session("session-1")
    assert store.session_ids() == set()


def test_managed_audiobook_publication_is_asset_scoped_and_atomic(tmp_path):
    store = _store(tmp_path)
    fingerprint = "a" * 64
    work = store.create_audiobook_work_dir("session-1")
    (work / "media").mkdir()
    (work / "media" / "000001.mp3").write_bytes(b"audio")
    (work / "manifest.json").write_text(
        json.dumps(
            {
                "version": 1,
                "kind": "managed_audiobook",
                "fingerprint": fingerprint,
                "tracks": [{"media_path": "media/000001.mp3"}],
            }
        ),
        encoding="utf-8",
    )

    store.finalize_audiobook_manifest(work, asset_id="asset-1", fingerprint=fingerprint)
    published = store.publish_audiobook(
        work, asset_id="asset-1", fingerprint=fingerprint
    )

    manifest = json.loads(published.file_path.read_text(encoding="utf-8"))
    assert published.reused is False
    assert manifest["asset_id"] == "asset-1"
    assert manifest["book_id"] == "managed-asset-1"
    assert store.find_published_audiobook(asset_id="asset-1") == published.__class__(
        file_path=published.file_path,
        storage_rel_path=published.storage_rel_path,
        reused=True,
    )
    removed = store.quarantine_removed_audiobook(
        published.storage_rel_path, asset_id="asset-1"
    )
    assert removed is not None
    assert (removed / "media" / "000001.mp3").read_bytes() == b"audio"
