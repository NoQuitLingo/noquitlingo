import gzip
import hashlib
import json
from dataclasses import replace
import tracemalloc

import pytest
from pydantic import ValidationError

from app.services.content_providers.epub import artifact_codec as codec
from app.services.content_providers.epub.artifact_pack import (
    EpubPackedArtifactMap,
    repack_canonical_artifact,
    write_packed_artifact,
)
from app.services.content_providers.epub.scratch import DiskText, EpubScratch
from tests.test_epub_artifact_access import _build, _write_book


def test_complete_pack_preserves_canonical_bytes_and_exact_chapter_ranges(tmp_path):
    artifact = _build(_write_book(tmp_path / "source.epub", prefix="Chapter café 中文"))
    canonical = b"".join(codec.iter_artifact_envelope_bytes(artifact))
    output, mapping = tmp_path / "packed.gz", tmp_path / "map.json"
    result = write_packed_artifact(artifact, packed_path=output, map_path=mapping)
    packed = output.read_bytes()
    assert gzip.decompress(packed) == canonical
    assert result.gzip_sha256 == hashlib.sha256(packed).hexdigest()
    assert result.envelope_sha256 == hashlib.sha256(canonical).hexdigest()
    assert EpubPackedArtifactMap.model_validate_json(mapping.read_bytes()) == result
    assert result.artifact_key == artifact.artifact_key
    decoded = codec.artifact_from_envelope(json.loads(gzip.decompress(packed)))
    assert codec.compute_artifact_key(decoded) == artifact.artifact_key
    assert decoded.documents == artifact.documents  # Rich evidence, not just chapters.
    payload = json.loads(canonical)["payload"]
    for member in result.members:
        fragment = gzip.decompress(
            packed[member.offset : member.offset + member.length]
        )
        assert (
            fragment
            == canonical[
                member.decoded_offset : member.decoded_offset + member.decoded_length
            ]
        )
        assert hashlib.sha256(fragment).hexdigest() == member.sha256
        if member.kind == "article":
            assert json.loads(fragment) == payload["articles"][member.ordinal]
        elif member.kind in ("package", "parse_report"):
            assert json.loads(fragment) == payload[member.kind]
    assert sum(m.kind == "article" for m in result.members) == 3
    # Encoding has no path/time/platform-dependent gzip filename/mtime.
    again = write_packed_artifact(
        artifact, packed_path=tmp_path / "second.gz", map_path=tmp_path / "second.json"
    )
    assert result == again
    assert (tmp_path / "second.gz").read_bytes() == packed


@pytest.mark.parametrize("chunk_size", [1, 13, 65536, 4 * 1024 * 1024])
def test_fragment_boundaries_do_not_depend_on_coalesced_chunk_shapes(
    tmp_path, monkeypatch, chunk_size
):
    artifact = _build(_write_book(tmp_path / "source.epub"))
    reference = write_packed_artifact(
        artifact,
        packed_path=tmp_path / "reference.gz",
        map_path=tmp_path / "reference.json",
    )
    original = codec._coalesce_byte_chunks
    monkeypatch.setattr(
        codec,
        "_coalesce_byte_chunks",
        lambda chunks, **_: original(chunks, chunk_size=chunk_size),
    )
    actual = write_packed_artifact(
        artifact, packed_path=tmp_path / "actual.gz", map_path=tmp_path / "actual.json"
    )
    assert actual == reference


def test_large_disk_backed_chapter_is_not_flattened_or_buffered_by_the_packer(
    tmp_path, monkeypatch
):
    artifact = _build(_write_book(tmp_path / "source.epub"))
    scratch = EpubScratch()
    text = scratch.joined_text(
        'A streaming sentence with "quotes" and 中文. ' * 20 for _ in range(6000)
    )
    articles = [dict(article) for article in artifact.articles]
    articles[0]["full_text"] = text
    candidate = replace(artifact, articles=tuple(articles))
    candidate = replace(candidate, artifact_key=codec.compute_artifact_key(candidate))

    def forbidden(_):
        raise AssertionError("packer flattened whole-chapter DiskText")

    monkeypatch.setattr(DiskText, "__str__", forbidden)
    tracemalloc.start()
    try:
        result = write_packed_artifact(
            candidate,
            packed_path=tmp_path / "large.gz",
            map_path=tmp_path / "large.json",
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    chapter = next(m for m in result.members if m.kind == "article" and m.ordinal == 0)
    assert chapter.decoded_length > 4 * 1024 * 1024
    assert peak < 2 * 1024 * 1024


def test_offline_repacking_retains_exact_existing_envelope_without_source_epub(
    tmp_path,
):
    source = _write_book(tmp_path / "source.epub")
    artifact = _build(source)
    canonical = b"".join(codec.iter_artifact_envelope_bytes(artifact))
    old = tmp_path / "old.gz"
    old.write_bytes(gzip.compress(canonical, mtime=0))
    source.unlink()
    result = repack_canonical_artifact(
        old,
        artifact_key=artifact.artifact_key,
        packed_path=tmp_path / "packed.gz",
        map_path=tmp_path / "map.json",
    )
    assert gzip.decompress((tmp_path / "packed.gz").read_bytes()) == canonical
    assert result.artifact_key == artifact.artifact_key
    assert old.exists()
    assert list(tmp_path.glob("*.gz")) == [old, tmp_path / "packed.gz"]


@pytest.mark.parametrize("failure", ["semantic_key", "map_exists", "mutated_source"])
def test_failed_pack_removes_only_its_own_partial_outputs(
    tmp_path, monkeypatch, failure
):
    from app.services.content_providers.epub import access_scan

    artifact = _build(_write_book(tmp_path / "source.epub"))
    packed, mapping = tmp_path / "packed.gz", tmp_path / "map.json"
    if failure == "map_exists":
        mapping.write_bytes(b"existing unrelated map")
        with pytest.raises(FileExistsError):
            write_packed_artifact(artifact, packed_path=packed, map_path=mapping)
        assert mapping.read_bytes() == b"existing unrelated map"
    elif failure == "semantic_key":
        with pytest.raises(codec.EpubArtifactCodecError):
            write_packed_artifact(
                replace(artifact, artifact_key="a" * 64),
                packed_path=packed,
                map_path=mapping,
            )
        assert not mapping.exists()
    else:
        old = tmp_path / "old.gz"
        canonical = b"".join(codec.iter_artifact_envelope_bytes(artifact))
        old.write_bytes(gzip.compress(canonical, mtime=0))
        original = access_scan.scan_access_metadata

        def mutate_after_verification(*args):
            result = original(*args)
            old.write_bytes(
                gzip.compress(canonical.replace(b"stable", b"mutate"), mtime=0)
            )
            return result

        monkeypatch.setattr(
            access_scan, "scan_access_metadata", mutate_after_verification
        )
        with pytest.raises(codec.EpubArtifactCodecError):
            repack_canonical_artifact(
                old,
                artifact_key=artifact.artifact_key,
                packed_path=packed,
                map_path=mapping,
            )
        assert not mapping.exists()
    assert not packed.exists()


@pytest.mark.parametrize("corruption", ["gap", "overlap", "ordinal", "size", "extra"])
def test_required_map_rejects_incomplete_or_ambiguous_layouts(tmp_path, corruption):
    artifact = _build(_write_book(tmp_path / "source.epub"))
    result = write_packed_artifact(
        artifact, packed_path=tmp_path / "packed.gz", map_path=tmp_path / "map.json"
    )
    raw = result.model_dump(mode="json")
    if corruption == "gap":
        raw["members"][1]["offset"] += 1
    elif corruption == "overlap":
        raw["members"][1]["decoded_offset"] -= 1
    elif corruption == "ordinal":
        next(m for m in raw["members"] if m["kind"] == "article")["ordinal"] = 3
    elif corruption == "size":
        raw["envelope_size"] += 1
    else:
        raw["unexpected"] = True
    with pytest.raises(ValidationError):
        EpubPackedArtifactMap.model_validate_json(json.dumps(raw))
