import hashlib
from types import SimpleNamespace

import pytest
from sqlalchemy.dialects import sqlite

from app.services.content.core.content_analysis import (
    FIRST_WORDS_LIMIT,
    ContentAnalysisService,
)


def test_compute_hash_is_stable_and_md5_based():
    service = ContentAnalysisService()
    title = "An Example Title"

    assert (
        service._compute_hash(title) == hashlib.md5(title.encode("utf-8")).hexdigest()
    )


def test_truncate_content_returns_full_text_when_short():
    service = ContentAnalysisService()
    text = "one two three"

    assert service._truncate_content(text) == text


def test_truncate_content_keeps_head_and_tail_for_long_text():
    service = ContentAnalysisService()
    words = [f"w{i}" for i in range(FIRST_WORDS_LIMIT + 1500)]
    text = " ".join(words)

    truncated = service._truncate_content(text)

    assert "[...]" in truncated
    assert truncated.startswith(" ".join(words[:5]))
    assert truncated.endswith(" ".join(words[-5:]))


@pytest.mark.asyncio
async def test_analyze_article_parses_response_and_filters_topics(monkeypatch):
    service = ContentAnalysisService()

    async def fake_chat_complete(messages, temperature):
        assert messages[0]["role"] == "system"
        assert messages[1]["role"] == "user"
        assert temperature == 0.3
        return (
            "```json\n"
            '{"summary_en":"EN","summary_zh":"ZH",'
            '"key_topics":["Tech","NotAllowed"],'
            '"difficulty_hint":"Advanced"}'
            "\n```"
        )

    from app.services.content.core import content_analysis as module

    monkeypatch.setattr(module.llm_service, "chat_complete", fake_chat_complete)

    result = await service._analyze_article("Title", "some content")

    assert result == {
        "summary_en": "EN",
        "summary_zh": "ZH",
        "key_topics": ["Tech"],
        "difficulty_hint": "Advanced",
    }


@pytest.mark.asyncio
async def test_analyze_article_returns_none_on_invalid_json(monkeypatch):
    service = ContentAnalysisService()

    async def fake_chat_complete(_messages, _temperature):
        return "not-json"

    from app.services.content.core import content_analysis as module

    monkeypatch.setattr(module.llm_service, "chat_complete", fake_chat_complete)

    assert await service._analyze_article("Title", "some content") is None


@pytest.mark.asyncio
async def test_record_persistent_failure_uses_sqlite_conflict_target(monkeypatch):
    service = ContentAnalysisService()
    statements = []

    class FakeSession:
        bind = SimpleNamespace(dialect=SimpleNamespace(name="sqlite"))

        async def execute(self, stmt):
            statements.append(stmt)

        async def commit(self):
            return None

    class FakeSessionContext:
        async def __aenter__(self):
            return FakeSession()

        async def __aexit__(self, exc_type, exc_val, exc_tb):
            return None

    from app.services.content.core import content_analysis as module

    monkeypatch.setattr(module, "AsyncSessionLocal", lambda: FakeSessionContext())

    await service._record_persistent_failure("hash-1", "Title", "failure")

    sql = str(statements[0].compile(dialect=sqlite.dialect()))
    assert "ON CONFLICT (title_hash)" in sql
    assert "ON CONSTRAINT" not in sql


@pytest.mark.asyncio
async def test_analyze_all_epubs_skips_when_already_running():
    service = ContentAnalysisService()
    service._is_running = True

    result = await service.analyze_all_epubs()

    assert result == {"status": "already_running"}


@pytest.mark.asyncio
async def test_get_cached_overviews_returns_empty_for_empty_titles():
    service = ContentAnalysisService()

    assert await service.get_cached_overviews([]) == {}


@pytest.mark.asyncio
async def test_analyze_all_epubs_returns_zero_stats_when_dir_missing(
    monkeypatch, tmp_path
):
    service = ContentAnalysisService()

    from app.services.content.core import content_analysis as module

    class FakeProvider:
        EPUB_DIR = tmp_path / "missing"

    monkeypatch.setattr(module, "EpubProvider", FakeProvider)

    stats = await service.analyze_all_epubs()

    assert stats["total_articles"] == 0
    assert stats["already_cached"] == 0
    assert stats["newly_analyzed"] == 0
    assert stats["failed"] == 0


@pytest.mark.asyncio
async def test_analyze_all_epubs_collects_articles_in_fresh_process(
    monkeypatch, tmp_path
):
    service = ContentAnalysisService()
    epub_dir = tmp_path / "epubs"
    epub_dir.mkdir()

    from app.services.content.core import content_analysis as module

    class FakeProvider:
        EPUB_DIR = epub_dir

    calls = []

    async def fake_run_in_fresh_process(func, *args):
        calls.append((func, args))
        return []

    monkeypatch.setattr(module, "EpubProvider", FakeProvider)
    monkeypatch.setattr(
        module, "run_in_fresh_process", fake_run_in_fresh_process, raising=False
    )

    stats = await service.analyze_all_epubs()

    assert calls == [(module._collect_epub_articles_for_analysis, ())]
    assert stats["total_articles"] == 0


@pytest.mark.asyncio
async def test_analyze_all_epubs_filters_cached_short_toc_and_failures(
    monkeypatch, tmp_path
):
    service = ContentAnalysisService()
    epub_dir = tmp_path / "epubs"
    epub_dir.mkdir()
    (epub_dir / "book.epub").write_bytes(b"epub")

    long_text = " ".join(["word"] * 60)
    short_text = " ".join(["word"] * 10)

    from app.services.content.core import content_analysis as module

    class FakeProvider:
        EPUB_DIR = epub_dir

        def get_articles(self, _filename):
            return [
                {"is_toc": True, "title": "TOC", "full_text": long_text},
                {"is_toc": False, "title": "Short", "full_text": short_text},
                {"is_toc": False, "title": "A", "full_text": long_text},
                {"is_toc": False, "title": "B", "full_text": long_text},
                {"is_toc": False, "title": "C", "full_text": long_text},
            ]

    async def run_in_current_process(func, *args):
        return func(*args)

    monkeypatch.setattr(module, "EpubProvider", FakeProvider)
    monkeypatch.setattr(module, "run_in_fresh_process", run_in_current_process)

    hash_b = service._compute_hash("B")
    hash_c = service._compute_hash("C")

    async def fake_get_existing_hashes(_hashes):
        return {hash_b}

    async def fake_get_persistent_failures(_hashes):
        return {hash_c: 1}

    async def fake_process_article(_title, _full_text, _title_hash):
        return True

    monkeypatch.setattr(service, "_get_existing_hashes", fake_get_existing_hashes)
    monkeypatch.setattr(
        service, "_get_persistent_failures", fake_get_persistent_failures
    )
    monkeypatch.setattr(service, "_process_article", fake_process_article)

    stats = await service.analyze_all_epubs()

    assert stats["total_articles"] == 3
    assert stats["already_cached"] == 1
    assert stats["newly_analyzed"] == 1
    assert stats["failed"] == 0
    assert stats["circuit_broken"] is False


@pytest.mark.asyncio
async def test_analyze_all_epubs_triggers_circuit_breaker(monkeypatch, tmp_path):
    service = ContentAnalysisService()
    epub_dir = tmp_path / "epubs"
    epub_dir.mkdir()
    (epub_dir / "book.epub").write_bytes(b"epub")

    long_text = " ".join(["word"] * 60)

    from app.services.content.core import content_analysis as module

    class FakeProvider:
        EPUB_DIR = epub_dir

        def get_articles(self, _filename):
            return [
                {"is_toc": False, "title": "A", "full_text": long_text},
                {"is_toc": False, "title": "B", "full_text": long_text},
                {"is_toc": False, "title": "C", "full_text": long_text},
            ]

    async def run_in_current_process(func, *args):
        return func(*args)

    monkeypatch.setattr(module, "EpubProvider", FakeProvider)
    monkeypatch.setattr(module, "run_in_fresh_process", run_in_current_process)

    async def fake_get_existing_hashes(_hashes):
        return set()

    async def fake_get_persistent_failures(_hashes):
        return {}

    async def fake_process_article(_title, _full_text, _title_hash):
        return False

    monkeypatch.setattr(service, "_get_existing_hashes", fake_get_existing_hashes)
    monkeypatch.setattr(
        service, "_get_persistent_failures", fake_get_persistent_failures
    )
    monkeypatch.setattr(service, "_process_article", fake_process_article)

    stats = await service.analyze_all_epubs()

    assert stats["total_articles"] == 3
    assert stats["failed"] == 3
    assert stats["newly_analyzed"] == 0
    assert stats["circuit_broken"] is True


@pytest.mark.asyncio
async def test_get_cached_overviews_returns_mapped_values(monkeypatch):
    service = ContentAnalysisService()

    class FakeRow:
        def __init__(self):
            self.title_hash = "hash-1"
            self.key_topics = ["Tech"]
            self.difficulty_hint = "Intermediate"
            self.summary_en = "English"
            self.summary_zh = "Chinese"

    class FakeScalars:
        @staticmethod
        def all():
            return [FakeRow()]

    class FakeResult:
        @staticmethod
        def scalars():
            return FakeScalars()

    class FakeSession:
        async def execute(self, _stmt):
            return FakeResult()

    class FakeSessionContext:
        async def __aenter__(self):
            return FakeSession()

        async def __aexit__(self, exc_type, exc_val, exc_tb):
            return None

    from app.services.content.core import content_analysis as module

    monkeypatch.setattr(module, "AsyncSessionLocal", lambda: FakeSessionContext())

    result = await service.get_cached_overviews(["A title"])

    assert result == {
        "hash-1": {
            "key_topics": ["Tech"],
            "difficulty_hint": "Intermediate",
            "summary_en": "English",
            "summary_zh": "Chinese",
        }
    }
