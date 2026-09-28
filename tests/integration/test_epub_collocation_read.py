# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners
"""Selected cache-only state never treats raw cached JSON as normalized output."""

from contextlib import AsyncExitStack
import tracemalloc
from types import SimpleNamespace

import pytest
from sqlalchemy import insert

from app.models.orm import SentenceCollocationCache
from app.services.content.core.bundle_decorations import project_bundle_decorations
from app.services.content.reading import epub_collocation_read as reader
from app.services.content.core.reading_cache_projection import project_reading_state
from app.services.content_providers.epub.span_json import JsonWriter, Object
from app.services.content_providers.epub.sentence_window import (
    SentenceWindow,
    WindowSentence,
)
from app.services.core.managed_storage import StorageError
from app.services.learning.sentence_study_service import sentence_study_service
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration


def prepare(tmp_path, texts):
    path = tmp_path / "selected-text"
    offset = 0
    entries = []
    with path.open("wb") as output:
        for index, text in enumerate(texts):
            encoded = text.encode()
            output.write(encoded)
            entries.append(
                WindowSentence(
                    index,
                    offset,
                    len(encoded),
                    sentence_study_service.get_collocation_cache_key(text),
                )
            )
            offset += len(encoded)
    window = SentenceWindow(
        0, "start", 0, len(entries) - 1, len(entries), tuple(entries)
    )
    return SimpleNamespace(path=path, size=offset, window=window)


async def cache_rows(sessions, entries):
    async with sessions.kw["bind"].begin() as connection:
        await connection.run_sync(
            SentenceCollocationCache.__table__.create, checkfirst=True
        )
    if entries:
        async with sessions() as db:
            await db.execute(
                insert(SentenceCollocationCache),
                [
                    {
                        "sentence_hash": key,
                        "sentence_preview": "synthetic",
                        "collocations": value,
                    }
                    for key, value in entries
                ],
            )
            await db.commit()


@pytest.mark.asyncio
async def test_selected_cache_hits_are_normalized_once_without_sql_during_tokenization(
    publications, tmp_path, monkeypatch
):
    files, sessions, _, _ = publications
    texts = [
        "We take care and take care again.",
        "No phrases here.",
        "We take care and take care again.",
        "Missing result.",
    ]
    prepared = prepare(tmp_path, texts)
    raw = [
        {"text": "take care", "difficulty": 2},
        {"text": "not present", "start_word_idx": 0, "end_word_idx": 1},
    ]
    await cache_rows(
        sessions,
        [
            (prepared.window.sentences[0].cache_key, raw),
            (prepared.window.sentences[1].cache_key, []),
        ],
    )
    expected = sentence_study_service.normalize_cached_collocations(texts[0], raw)
    assert len(expected) == 2
    calls = []
    original = reader._normalize

    def checked(*args):
        assert sessions.kw["bind"].pool.checkedout() == 0
        calls.append(args[1].cache_key)
        return original(*args)

    monkeypatch.setattr(reader, "_normalize", checked)
    async with AsyncExitStack() as owners:
        result = await reader.read_epub_collocation_snapshot(
            files, prepared, session_factory=sessions, owners=owners
        )
        assert files.read_cache.used_bytes > 0
        assert result["requested_sentence_count"] == 4
        assert result["cache_hit_count"] == 3 and result["cache_miss_count"] == 1
        assert [entry["sentence_index"] for entry in result["entries"]] == [0, 1, 2]
        assert (
            result["entries"][0]["collocations"] == result["entries"][2]["collocations"]
        )
        assert result["entries"][1]["collocations"] == []
        # Pydantic exclude_none drops optional confidence/key values, like the legacy snapshot.
        assert [
            (item["start_word_idx"], item["end_word_idx"])
            for item in result["entries"][0]["collocations"]
        ] == [(1, 2), (4, 5)]
        assert calls == [prepared.window.sentences[0].cache_key]
    assert files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("cached", [False, True])
async def test_giant_missing_or_cached_empty_sentence_needs_no_text_read(
    publications, tmp_path, monkeypatch, cached
):
    files, sessions, _, _ = publications
    prepared = prepare(tmp_path, ["large word " * 100000])
    await cache_rows(
        sessions, [(prepared.window.sentences[0].cache_key, [])] if cached else []
    )
    prepared.path.unlink()

    def forbidden(*args, **kwargs):
        raise AssertionError(
            "a miss or cached empty result must not tokenize or open text"
        )

    monkeypatch.setattr(reader, "_normalize", forbidden)
    async with AsyncExitStack() as owners:
        result = await reader.read_epub_collocation_snapshot(
            files, prepared, session_factory=sessions, owners=owners
        )
        assert result["cache_hit_count"] == int(cached)
        assert result["cache_miss_count"] == int(not cached)
        assert len(result["entries"]) == int(cached)
    assert files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_giant_nonempty_hit_requires_admission_before_open_not_a_fake_cache_miss(
    publications, tmp_path, monkeypatch
):
    files, sessions, _, _ = publications
    prepared = prepare(tmp_path, ["take care " * 100000])
    await cache_rows(
        sessions,
        [
            (
                prepared.window.sentences[0].cache_key,
                [{"text": "take care", "difficulty": 2}],
            )
        ],
    )

    def forbidden(*args, **kwargs):
        raise AssertionError("unadmitted text may not be opened or normalized")

    monkeypatch.setattr(reader, "_normalize", forbidden)
    async with AsyncExitStack() as owners:
        with pytest.raises(StorageError) as error:
            await reader.read_epub_collocation_snapshot(
                files, prepared, session_factory=sessions, owners=owners
            )
        assert error.value.code == "storage.busy" and error.value.retryable
    assert files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("projection", ["state", "bundle"])
async def test_repeated_keys_charge_every_wire_position_not_only_shared_normalization(
    publications, tmp_path, projection
):
    files, sessions, _, _ = publications
    sentence = "take care " * 400
    prepared = prepare(tmp_path, [sentence] * 24)
    prepared.window = SentenceWindow(
        8, "client_hint", 0, 23, 24, prepared.window.sentences
    )
    cached = [
        {
            "text": "take care",
            "start_word_idx": offset * 2,
            "end_word_idx": offset * 2 + 1,
            "difficulty": 2,
        }
        for offset in range(400)
    ]
    await cache_rows(sessions, [(prepared.window.sentences[0].cache_key, cached)])
    tracemalloc.start()
    try:
        async with AsyncExitStack() as owners:
            snapshot = await reader.read_epub_collocation_snapshot(
                files, prepared, session_factory=sessions, owners=owners
            )
            source_id, revision = "epub:synthetic@u8:0", "a" * 64
            payload = {
                "id": source_id,
                "source_type": "epub",
                "metadata": {"artifact_key": revision},
                "study_highlights": [],
                "unclear_sentences": [],
                "reader_bootstrap": {
                    "schema_version": 1,
                    "navigation": {"previous": None, "next": None},
                    "lookup": {"count": 0, "capped": False},
                    "revisions": {"core": revision, "study": "content:0"},
                },
                "collocation_bootstrap": snapshot,
            }
            if projection == "state":
                encoded = (
                    project_reading_state(payload)
                    .model_dump_json(exclude_none=True)
                    .encode()
                )
                assert len(encoded) > 1024**2
            else:
                decorations, maximum = project_bundle_decorations(payload)
                with (tmp_path / "decorations.json").open("w+b") as destination:
                    writer = JsonWriter(destination, maximum=maximum)
                    writer.value(Object(decorations.items()))
                    assert writer.size > 1024**2
                    assert writer.size == maximum
            assert len(snapshot["entries"]) == 24
            assert all(
                len(entry["collocations"]) == 400 for entry in snapshot["entries"]
            )
            _, peak = tracemalloc.get_traced_memory()
            assert peak < files.read_cache.used_bytes
    finally:
        tracemalloc.stop()
    assert files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_short_private_text_is_an_integrity_failure(publications, tmp_path):
    files, sessions, _, _ = publications
    prepared = prepare(tmp_path, ["We take care."])
    await cache_rows(
        sessions,
        [
            (
                prepared.window.sentences[0].cache_key,
                [{"text": "take care", "start_word_idx": 1, "end_word_idx": 2}],
            )
        ],
    )
    prepared.path.write_bytes(b"short")
    async with AsyncExitStack() as owners:
        with pytest.raises(StorageError) as error:
            await reader.read_epub_collocation_snapshot(
                files, prepared, session_factory=sessions, owners=owners
            )
        assert error.value.code == "storage.integrity_failed"
    assert files.read_cache.used_bytes == 0
