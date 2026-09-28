# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners
"""Giant cached sentences use actual span counts, not sentence-sized hydration."""

from contextlib import AsyncExitStack
import tracemalloc

import pytest

from app.services.content.reading import epub_collocation_read as reader
from app.services.content.reading import epub_collocation_spans as streaming
from app.services.core.managed_storage import StorageError
from app.services.learning.sentence_study_service import sentence_study_service
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_epub_collocation_read import prepare, cache_rows
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["unmatched_giant", "tiny_prefix", "late_cjk"])
async def test_giant_token_cached_hits_preserve_full_normalizer_without_sql_during_scan(
    publications, tmp_path, monkeypatch, kind
):
    files, sessions, _, _ = publications
    token = ("" if kind == "unmatched_giant" else "İ") + "q" * (512 * 1024)
    token += "文" if kind == "late_cjk" else ""
    sentence = token + " take care then take care."
    cached = [
        {"text": "take care"},
        {"text": "i take", "start_word_idx": 0, "end_word_idx": 1},
    ]
    expected = sentence_study_service.normalize_cached_collocations(sentence, cached)
    expected = [
        {key: value for key, value in item.items() if value is not None}
        for item in expected
    ]
    prepared = prepare(tmp_path, [sentence])
    await cache_rows(sessions, [(prepared.window.sentences[0].cache_key, cached)])
    original_measure, original_normalize = streaming._measure, streaming._normalize
    calls = []

    def measured(*args):
        assert sessions.kw["bind"].pool.checkedout() == 0
        result = original_measure(*args)
        calls.append(("measure", result.count))
        return result

    def normalized(*args):
        assert sessions.kw["bind"].pool.checkedout() == 0
        result = original_normalize(*args)
        calls.append(("normalize", len(result)))
        _, peak = tracemalloc.get_traced_memory()
        assert peak < files.read_cache.used_bytes
        return result

    def forbidden(*args, **kwargs):
        raise AssertionError("cannot hydrate a giant cached sentence")

    monkeypatch.setattr(reader, "_normalize", forbidden)
    monkeypatch.setattr(streaming, "_measure", measured)
    monkeypatch.setattr(streaming, "_normalize", normalized)
    tracemalloc.start()
    try:
        async with AsyncExitStack() as owners:
            result = await reader.read_epub_collocation_snapshot(
                files, prepared, session_factory=sessions, owners=owners
            )
            assert result["cache_hit_count"] == 1
            assert result["cache_miss_count"] == 0
            assert result["entries"][0]["collocations"] == expected
            assert 0 < files.read_cache.used_bytes < 1024**2
    finally:
        tracemalloc.stop()
    assert [kind for kind, _ in calls] == ["measure", "normalize"]
    assert files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_repeated_positions_reuse_one_span_normalization_and_own_wire_copies(
    publications, tmp_path, monkeypatch
):
    files, sessions, _, _ = publications
    sentence = "large " * 10000 + "take care"
    prepared = prepare(tmp_path, [sentence] * 24)
    await cache_rows(
        sessions, [(prepared.window.sentences[0].cache_key, [{"text": "take care"}])]
    )
    original = streaming._normalize
    calls = []

    def checked(*args):
        calls.append(True)
        return original(*args)

    monkeypatch.setattr(streaming, "_normalize", checked)
    async with AsyncExitStack() as owners:
        result = await reader.read_epub_collocation_snapshot(
            files, prepared, session_factory=sessions, owners=owners
        )
        assert result["cache_hit_count"] == 24
        assert len(result["entries"]) == 24
        assert all(len(entry["collocations"]) == 1 for entry in result["entries"])
        assert files.read_cache.used_bytes > 300 * 1024
    assert calls == [True]
    assert files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_actual_candidate_admission_precedes_materialization_not_sentence_scan(
    publications, tmp_path, monkeypatch
):
    files, sessions, _, _ = publications
    prepared = prepare(tmp_path, ["take care " * 10000])
    await cache_rows(
        sessions, [(prepared.window.sentences[0].cache_key, [{"text": "take care"}])]
    )
    original = streaming._measure
    counts = []

    def measured(*args):
        value = original(*args)
        counts.append(value.count)
        return value

    def forbidden(*args, **kwargs):
        raise AssertionError("unadmitted result inventory cannot be materialized")

    monkeypatch.setattr(streaming, "_measure", measured)
    monkeypatch.setattr(streaming, "_normalize", forbidden)
    monkeypatch.setattr(reader, "_normalize", forbidden)
    async with AsyncExitStack() as owners:
        with pytest.raises(StorageError) as caught:
            await reader.read_epub_collocation_snapshot(
                files, prepared, session_factory=sessions, owners=owners
            )
        assert caught.value.code == "storage.busy" and caught.value.retryable
    assert counts == [10000]
    assert files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "cached",
    [
        [{"text": "take care", "start_word_idx": 0, "end_word_idx": 1}],
        [{"text": "single"}],
        [{"text": "take care", "start_word_idx": "bad", "end_word_idx": 1}],
        [None],
    ],
)
async def test_missing_tail_does_not_hide_behind_an_early_match_or_invalid_cache(
    publications, tmp_path, monkeypatch, cached
):
    files, sessions, _, _ = publications
    prepared = prepare(tmp_path, ["take care " + "large " * 10000])
    await cache_rows(sessions, [(prepared.window.sentences[0].cache_key, cached)])
    monkeypatch.setattr(reader, "_working_bytes", lambda *args: 1 << 40)
    prepared.path.write_bytes(b"take care")
    async with AsyncExitStack() as owners:
        with pytest.raises(StorageError) as caught:
            await reader.read_epub_collocation_snapshot(
                files, prepared, session_factory=sessions, owners=owners
            )
        assert caught.value.code == "storage.integrity_failed"
    assert files.read_cache.used_bytes == 0
