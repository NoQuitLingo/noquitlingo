from concurrent.futures import ThreadPoolExecutor
import hashlib
import os
from threading import Barrier, Lock

import pytest

from app.services.content.core import source_snapshot
from app.services.content_providers.pdf import source_identity


def _revision(data: bytes) -> str:
    return f"sha256:{hashlib.sha256(data).hexdigest()}"


@pytest.fixture(autouse=True)
def _clear_pdf_identity_cache():
    source_snapshot._clear_snapshot_cache_for_tests()
    yield
    source_snapshot._clear_snapshot_cache_for_tests()


def test_pdf_source_identity_rejects_same_size_and_mtime_replacement(tmp_path):
    original = b"original"
    replacement = b"replaced"
    assert len(original) == len(replacement)
    pdf_path = tmp_path / "sample.pdf"
    pdf_path.write_bytes(original)
    indexed_stat = pdf_path.stat()

    source_identity.validate_pdf_source_identity(
        pdf_path,
        expected_document_revision=_revision(original),
        expected_size_bytes=indexed_stat.st_size,
        expected_mtime_ns=indexed_stat.st_mtime_ns,
    )

    pdf_path.write_bytes(replacement)
    os.utime(
        pdf_path,
        ns=(pdf_path.stat().st_atime_ns, indexed_stat.st_mtime_ns),
    )

    with pytest.raises(
        source_identity.PdfDocumentRevisionMismatchError,
        match="indexed revision",
    ):
        source_identity.validate_pdf_source_identity(
            pdf_path,
            expected_document_revision=_revision(original),
            expected_size_bytes=indexed_stat.st_size,
            expected_mtime_ns=indexed_stat.st_mtime_ns,
        )


def test_verified_snapshot_never_exposes_same_fingerprint_replacement(
    tmp_path, monkeypatch
):
    original = b"original"
    replacement = b"replaced"
    pdf_path = tmp_path / "sample.pdf"
    pdf_path.write_bytes(original)
    monkeypatch.setattr(
        source_snapshot,
        "_source_fingerprint",
        lambda _stat: (1, 2, len(original), 3, 4),
    )

    first = source_identity.acquire_verified_pdf_snapshot(
        pdf_path,
        expected_document_revision=_revision(original),
        expected_size_bytes=None,
        expected_mtime_ns=None,
    )
    try:
        pdf_path.write_bytes(replacement)
        second = source_identity.acquire_verified_pdf_snapshot(
            pdf_path,
            expected_document_revision=_revision(original),
            expected_size_bytes=None,
            expected_mtime_ns=None,
        )
        try:
            with second.open() as snapshot_file:
                assert snapshot_file.read() == original
        finally:
            second.release()
    finally:
        first.release()


def test_verified_snapshot_rejects_size_limit_before_hashing(tmp_path, monkeypatch):
    pdf_path = tmp_path / "sample.pdf"
    pdf_bytes = b"0123456789"
    pdf_path.write_bytes(pdf_bytes)
    revision = _revision(pdf_bytes)
    monkeypatch.setattr(
        source_snapshot.hashlib,
        "sha256",
        lambda: (_ for _ in ()).throw(AssertionError("must not hash")),
    )

    with pytest.raises(source_identity.PdfSnapshotSizeLimitError):
        source_identity.acquire_verified_pdf_snapshot(
            pdf_path,
            expected_document_revision=revision,
            expected_size_bytes=None,
            expected_mtime_ns=None,
            max_bytes=9,
        )


def test_concurrent_snapshot_leases_share_one_verified_copy(tmp_path, monkeypatch):
    pdf_bytes = b"concurrent snapshot bytes"
    pdf_path = tmp_path / "sample.pdf"
    pdf_path.write_bytes(pdf_bytes)
    original_copy = source_snapshot._copy_verified_snapshot
    copy_calls = 0
    copy_calls_lock = Lock()
    start = Barrier(8)

    def counted_copy(*args, **kwargs):
        nonlocal copy_calls
        with copy_calls_lock:
            copy_calls += 1
        return original_copy(*args, **kwargs)

    monkeypatch.setattr(source_snapshot, "_copy_verified_snapshot", counted_copy)

    def acquire():
        start.wait(timeout=2)
        return source_identity.acquire_verified_pdf_snapshot(
            pdf_path,
            expected_document_revision=_revision(pdf_bytes),
            expected_size_bytes=None,
            expected_mtime_ns=None,
        )

    with ThreadPoolExecutor(max_workers=8) as executor:
        leases = list(executor.map(lambda _index: acquire(), range(8)))
    try:
        assert copy_calls == 1
        assert len({lease.path for lease in leases}) == 1
        with leases[0].open() as snapshot_file:
            assert snapshot_file.read() == pdf_bytes
    finally:
        for lease in leases:
            lease.release()


def test_invalidated_cached_snapshot_survives_until_active_lease_releases(
    tmp_path,
):
    pdf_bytes = b"stable snapshot bytes"
    pdf_path = tmp_path / "sample.pdf"
    pdf_path.write_bytes(pdf_bytes)
    first = source_identity.acquire_verified_pdf_snapshot(
        pdf_path,
        expected_document_revision=_revision(pdf_bytes),
        expected_size_bytes=None,
        expected_mtime_ns=None,
    )
    first_path = first.path

    stat = pdf_path.stat()
    os.utime(pdf_path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1))
    second = source_identity.acquire_verified_pdf_snapshot(
        pdf_path,
        expected_document_revision=_revision(pdf_bytes),
        expected_size_bytes=None,
        expected_mtime_ns=None,
    )
    try:
        assert second.path != first_path
        assert first_path.is_file()
        with first.open() as snapshot_file:
            assert snapshot_file.read() == pdf_bytes
    finally:
        first.release()
        second.release()

    assert not first_path.exists()
    assert second.path.is_file()


def test_snapshot_cache_eviction_removes_only_released_entries(tmp_path, monkeypatch):
    monkeypatch.setattr(source_snapshot, "_SNAPSHOT_CACHE_MAX_ENTRIES", 1)
    first_bytes = b"first"
    second_bytes = b"second"
    first_source = tmp_path / "first.pdf"
    second_source = tmp_path / "second.pdf"
    first_source.write_bytes(first_bytes)
    second_source.write_bytes(second_bytes)

    first = source_identity.acquire_verified_pdf_snapshot(
        first_source,
        expected_document_revision=_revision(first_bytes),
        expected_size_bytes=None,
        expected_mtime_ns=None,
    )
    first_path = first.path
    first.release()
    assert first_path.is_file()

    second = source_identity.acquire_verified_pdf_snapshot(
        second_source,
        expected_document_revision=_revision(second_bytes),
        expected_size_bytes=None,
        expected_mtime_ns=None,
    )
    second_path = second.path
    second.release()

    assert not first_path.exists()
    assert second_path.is_file()


def test_pdf_source_identity_validates_the_served_descriptor(tmp_path):
    pdf_bytes = b"stable bytes"
    pdf_path = tmp_path / "sample.pdf"
    pdf_path.write_bytes(pdf_bytes)
    indexed_stat = pdf_path.stat()

    with pdf_path.open("rb") as file:
        source_identity.validate_pdf_source_identity(
            pdf_path,
            expected_document_revision=_revision(pdf_bytes),
            expected_size_bytes=indexed_stat.st_size,
            expected_mtime_ns=indexed_stat.st_mtime_ns,
            file=file,
        )
        assert file.read() == pdf_bytes
