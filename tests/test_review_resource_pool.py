"""Synthetic future publication only: no corpus, application DB or private host."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
import os
from pathlib import Path
import threading
from urllib.parse import urlsplit

import pytest

from scripts.benchmarks import epub_review
from scripts.benchmarks import review_publication as publication
from scripts.benchmarks import review_resource_pool as resources


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def roots(tmp_path):
    control = tmp_path / "control"
    (control / "batches").mkdir(parents=True)
    return {
        "control": control,
        "bundle": tmp_path / "bundle",
        "pool_root": tmp_path / "pool",
    }


def batch(paths, name, files):
    folder = paths["control"] / "batches" / name
    folder.mkdir()
    rows = [
        {
            "relative": relative,
            "sha256": digest(raw),
            "bytes": len(raw),
            "resource": pooled,
        }
        for relative, (raw, pooled) in files.items()
    ]
    spec = {
        "schema": publication.SCHEMA,
        "batch": name,
        "remote_bundle": str(paths["bundle"]),
        "local_successes_are_staging_replicas_only": True,
        "files": rows,
    }
    source = folder / "spec.json"
    source.write_text(json.dumps(spec), encoding="utf8")
    return source, digest(source.read_bytes())


def prepare(paths, name, files):
    spec, expected = batch(paths, name, files)
    result = publication.publish(spec, expected, "prepare", **paths, free_floor_bytes=0)
    incoming = Path(result["incoming"])
    for relative, (raw, _) in files.items():
        (incoming / relative).write_bytes(
            raw
        )  # Independent new uploads, not source links.
    return spec, expected, incoming


def commit(paths, spec, expected):
    return publication.publish(
        spec, expected, "commit", **paths, uploaders_stopped=True, free_floor_bytes=0
    )


def test_publication_conserves_paths_provenance_and_actual_http_reads(tmp_path):
    paths = roots(tmp_path)
    first = "books/" + "a" * 64 + "/assets/picture.png"
    second = "books/" + "b" * 64 + "/assets/font.woff"
    unpooled = "books/" + "c" * 64 + "/assets/separate.png"
    raw = b"same exact resource bytes" * 40
    files = {
        first: (raw, True),
        second: (raw, True),
        unpooled: (raw, False),
        "books/first.json": (b'{"source":"first","role":"reference"}', False),
        "books/second.json": (b'{"source":"second","role":"native"}', False),
    }
    spec, expected, incoming = prepare(paths, "part-001", files)
    with pytest.raises(resources.ResourcePoolError, match="closure"):
        publication.publish(spec, expected, "commit", **paths, free_floor_bytes=0)
    receipt = commit(paths, spec, expected)
    canonical = paths["pool_root"] / digest(raw)[:2] / digest(raw)
    assert sum(row["object_created"] for row in receipt["pooled_resources"]) == 1
    assert os.path.samefile(canonical, incoming / first)
    assert os.path.samefile(canonical, incoming / second)
    assert os.path.samefile(canonical, paths["bundle"] / first)
    assert os.path.samefile(canonical, paths["bundle"] / second)
    assert not os.path.samefile(canonical, paths["bundle"] / unpooled)
    assert receipt["bytes"] == sum(len(value[0]) for value in files.values())
    for relative, (body, _) in files.items():
        assert (paths["bundle"] / relative).read_bytes() == body
    assert (paths["bundle"] / "books/first.json").read_bytes() != (
        paths["bundle"] / "books/second.json"
    ).read_bytes()
    # Seal the new synthetic bundle only after publication, then use the existing
    # unmodified read-only HTTP boundary, not a mocked resource loader.
    (paths["bundle"] / "manifest.json").write_text(
        json.dumps({"schema": "epub-repair-review-bundle-v1"})
    )
    (paths["bundle"] / "index.html").write_text("<!doctype html><title>Fixture</title>")
    server, launch = epub_review.review_server(paths["bundle"])
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
    try:
        conn.request("GET", "/?" + urlsplit(launch).query)
        response = conn.getresponse()
        cookie = response.getheader("Set-Cookie").split(";", 1)[0]
        response.read()
        for relative in (first, second):
            conn.request("GET", "/" + relative, headers={"Cookie": cookie})
            response = conn.getresponse()
            assert response.status == 200 and response.read() == raw
    finally:
        conn.close()
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
    with pytest.raises(resources.ResourcePoolError, match="assembled/served"):
        publication.publish(
            *batch(paths, "part-002", {"new.bin": (b"new", False)}),
            "prepare",
            **paths,
            free_floor_bytes=0,
        )


def test_cross_batch_atomic_winner_relinks_retained_incoming(tmp_path, monkeypatch):
    paths = roots(tmp_path)
    raw = b"one immutable resource" * 100
    a = prepare(paths, "part-001", {"book-a/image.bin": (raw, True)})
    b = prepare(paths, "part-002", {"book-b/other.bin": (raw, True)})
    canonical = paths["pool_root"] / digest(raw)[:2] / digest(raw)
    original = os.link
    barrier = threading.Barrier(2, timeout=10)

    def competing_link(source, destination, *args, **kwargs):
        if Path(destination) == canonical:
            barrier.wait()
        return original(source, destination, *args, **kwargs)

    monkeypatch.setattr(resources.os, "link", competing_link)
    with ThreadPoolExecutor(max_workers=2) as workers:
        results = list(
            workers.map(lambda value: commit(paths, value[0], value[1]), (a, b))
        )
    assert (
        sum(
            row["object_created"]
            for value in results
            for row in value["pooled_resources"]
        )
        == 1
    )
    for incoming, relative in ((a[2], "book-a/image.bin"), (b[2], "book-b/other.bin")):
        assert os.path.samefile(canonical, incoming / relative)
        assert os.path.samefile(canonical, paths["bundle"] / relative)
    assert canonical.read_bytes() == raw


def test_seal_refuses_live_writer_ack_and_prelinked_historical_input(tmp_path):
    incoming = resources.create_incoming(tmp_path / "incoming")
    historical = tmp_path / "historical.bin"
    historical.write_bytes(b"old evidence")
    os.link(historical, incoming / "asset.bin")
    expected = {"asset.bin": (digest(b"old evidence"), len(b"old evidence"))}
    with pytest.raises(resources.ResourcePoolError, match="Stopped uploaders"):
        resources.seal_incoming(incoming, expected, uploaders_stopped=False)
    before = historical.stat()
    with pytest.raises(resources.ResourcePoolError, match="singly linked"):
        resources.seal_incoming(incoming, expected, uploaders_stopped=True)
    assert (
        historical.read_bytes() == b"old evidence"
        and historical.stat().st_mtime_ns == before.st_mtime_ns
    )
    assert not (incoming / ".review-resource-seal.json").exists()


@pytest.mark.parametrize("wrong", ["hash", "size"])
def test_entire_batch_verified_before_any_pool_or_final_link(tmp_path, wrong):
    paths = roots(tmp_path)
    files = {"good.bin": (b"good", True), "bad.bin": (b"expected", True)}
    spec, expected, incoming = prepare(paths, "part-001", files)
    (incoming / "bad.bin").write_bytes(b"differen" if wrong == "hash" else b"short")
    with pytest.raises(resources.ResourcePoolError, match="digest|size"):
        commit(paths, spec, expected)
    assert not list(paths["bundle"].iterdir())
    assert not list(paths["pool_root"].glob("*/*"))
    assert (incoming / "bad.bin").exists()


def test_corrupt_shared_object_is_never_overwritten(tmp_path):
    paths = roots(tmp_path)
    first = prepare(paths, "part-001", {"a.bin": (b"original", True)})
    commit(paths, first[0], first[1])
    canonical = paths["pool_root"] / digest(b"original")[:2] / digest(b"original")
    canonical.chmod(0o600)
    canonical.write_bytes(b"tampered")
    second = prepare(paths, "part-002", {"b.bin": (b"original", True)})
    with pytest.raises(resources.ResourcePoolError, match="digest"):
        commit(paths, second[0], second[1])
    assert canonical.read_bytes() == b"tampered"
    assert (second[2] / "b.bin").read_bytes() == b"original"
    assert not (paths["bundle"] / "b.bin").exists()


def test_failed_replacement_preserves_new_evidence_and_does_not_enroll(
    tmp_path, monkeypatch
):
    paths = roots(tmp_path)
    first = prepare(paths, "part-001", {"a.bin": (b"shared", True)})
    commit(paths, first[0], first[1])
    second = prepare(paths, "part-002", {"b.bin": (b"shared", True)})

    def failed_replace(*_args):
        raise OSError("injected replacement failure")

    monkeypatch.setattr(resources.os, "replace", failed_replace)
    with pytest.raises(OSError, match="injected"):
        commit(paths, second[0], second[1])
    assert (second[2] / "b.bin").read_bytes() == b"shared"
    assert list(second[2].glob(".b.bin.pool-*"))
    assert not (paths["bundle"] / "b.bin").exists()
    assert not (paths["control"] / "batches/part-002/committed.json").exists()


def test_full_logical_reserve_is_not_reduced_by_duplicates(tmp_path, monkeypatch):
    paths = roots(tmp_path)
    files = {"a.bin": (b"same", True), "b.bin": (b"same", True)}
    spec, expected = batch(paths, "part-001", files)
    monkeypatch.setattr(
        publication.shutil,
        "disk_usage",
        lambda _root: type("Space", (), {"free": 107})(),
    )
    with pytest.raises(resources.ResourcePoolError, match="Full declared-byte reserve"):
        publication.publish(spec, expected, "prepare", **paths, free_floor_bytes=100)
    assert not (paths["control"] / "incoming").exists()


def test_unmarked_pool_escape_and_reparse_paths_refused(tmp_path):
    unowned = tmp_path / "unowned"
    unowned.mkdir()
    with pytest.raises(FileNotFoundError):
        resources.ResourcePool(unowned)
    incoming = resources.create_incoming(tmp_path / "incoming")
    outside = tmp_path / "outside.bin"
    outside.write_bytes(b"outside")
    pool = resources.ResourcePool.create(tmp_path / "pool")
    with pytest.raises(resources.ResourcePoolError, match="disjoint"):
        pool.intern(
            outside,
            new_incoming_root=incoming,
            expected_sha256=digest(b"outside"),
            expected_size=7,
        )
    try:
        (incoming / "link.bin").symlink_to(outside)
    except OSError:
        pytest.skip("Filesystem/user cannot create symbolic links")
    with pytest.raises(resources.ResourcePoolError, match="Reparse/symlink"):
        resources.seal_incoming(
            incoming, {"link.bin": (digest(b"outside"), 7)}, uploaders_stopped=True
        )


def test_correct_bytes_do_not_admit_a_writable_canonical_object(tmp_path):
    paths = roots(tmp_path)
    first = prepare(paths, "part-001", {"a.bin": (b"shared", True)})
    commit(paths, first[0], first[1])
    canonical = paths["pool_root"] / digest(b"shared")[:2] / digest(b"shared")
    canonical.chmod(0o600)  # Bytes are correct; immutability alone is broken.
    second = prepare(paths, "part-002", {"b.bin": (b"shared", True)})
    with pytest.raises(resources.ResourcePoolError, match="writable"):
        commit(paths, second[0], second[1])
    assert canonical.read_bytes() == b"shared"
    assert not (paths["bundle"] / "b.bin").exists()
    assert not (paths["control"] / "batches/part-002/committed.json").exists()


def test_one_closed_seal_load_per_batch_not_per_resource(tmp_path, monkeypatch):
    paths = roots(tmp_path)
    spec, expected, _ = prepare(
        paths, "part-001", {f"asset-{i}.bin": (b"same bytes", True) for i in range(8)}
    )
    original = resources._read_control
    reads = []

    def bounded_control_read(path, *args):
        if path.name == ".review-resource-seal.json":
            reads.append(path)
        return original(path, *args)

    monkeypatch.setattr(resources, "_read_control", bounded_control_read)
    result = commit(paths, spec, expected)
    assert len(result["pooled_resources"]) == 8 and len(reads) == 1
