from __future__ import annotations

import asyncio

import pytest

from app.models.dictionary.collins_schemas import (
    CollinsEntry,
    CollinsSense,
    CollinsWord,
)


def test_dictionary_query_service_imports_exist():
    from app.services.dictionary.query_service import dictionary_query_service
    from app.services.dictionary.query_service import create_dictionary_query_service
    from app.services.dictionary.remote_query_service import (
        RemoteDictionaryQueryService,
    )
    from app.services.dictionary.sqlite_backend import SQLiteDictionaryBackend

    assert dictionary_query_service is not None
    assert create_dictionary_query_service is not None
    assert RemoteDictionaryQueryService is not None
    assert SQLiteDictionaryBackend is not None


@pytest.mark.asyncio
async def test_remote_query_service_fetches_structured_response(monkeypatch):
    from app.services.dictionary.remote_query_service import (
        RemoteDictionaryQueryService,
    )

    class _Response:
        def raise_for_status(self):
            return None

        def json(self):
            return {"word": "mucus", "found": True, "entries": []}

    class _Client:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url, params=None, headers=None):
            assert url == "http://dict-service/api/dictionary/ldoce/mucus"
            assert params == {"include_raw_html": "true"}
            assert headers == {"X-Dictionary-Service-Key": "secret"}
            return _Response()

    monkeypatch.setattr(
        "app.services.dictionary.remote_query_service.httpx.AsyncClient", _Client
    )

    service = RemoteDictionaryQueryService(
        base_url="http://dict-service", timeout_seconds=3.0, api_key="secret"
    )
    result = await service.lookup_ldoce("mucus", include_raw_html=True)

    assert result.found is True


def test_create_dictionary_query_service_supports_remote_impl(monkeypatch):
    from app.services.dictionary.query_service import create_dictionary_query_service
    from app.services.dictionary.remote_query_service import (
        RemoteDictionaryQueryService,
    )

    monkeypatch.setattr(
        "app.services.dictionary.query_service.settings.DICTIONARY_QUERY_MODE", "remote"
    )
    monkeypatch.setattr(
        "app.services.dictionary.query_service.settings.DICTIONARY_SERVICE_BASE_URL",
        "http://dict-service",
    )
    monkeypatch.setattr(
        "app.services.dictionary.query_service.settings.DICTIONARY_SERVICE_TIMEOUT_SECONDS",
        7.0,
    )
    monkeypatch.setattr(
        "app.services.dictionary.query_service.settings.DICTIONARY_SERVICE_API_KEY",
        "secret",
    )

    service = create_dictionary_query_service()

    assert isinstance(service, RemoteDictionaryQueryService)


@pytest.mark.asyncio
async def test_sqlite_backend_loads_source_metadata_without_shared_connections(
    monkeypatch,
):
    from app.services.dictionary.sqlite_backend import SQLiteDictionaryBackend

    backend = SQLiteDictionaryBackend(base_dir=r"resources/dictionaries")

    monkeypatch.setattr(
        "app.services.dictionary.sqlite_backend.os.path.exists", lambda _p: True
    )
    monkeypatch.setattr(
        "app.services.dictionary.sqlite_backend.os.walk",
        lambda _p: [
            (r"resources/dictionaries/collins", [], ["CollinsCOBUILD.db"]),
            (r"resources/dictionaries/ldoce", [], ["LDOCE6.db"]),
        ],
    )

    await backend.load()

    assert backend.is_loaded is True
    assert len(backend.sources["collins"]) == 1
    assert len(backend.sources["ldoce"]) == 1
    assert "conn" not in backend.sources["collins"][0]


@pytest.mark.asyncio
async def test_lookup_html_only_reads_requested_source(monkeypatch):
    from app.services.dictionary.sqlite_backend import SQLiteDictionaryBackend

    backend = SQLiteDictionaryBackend(base_dir=r"resources/dictionaries")
    backend.is_loaded = True
    backend.sources = {
        "collins": [{"name": "Collins.db", "path": "collins.db", "subdir": "collins"}],
        "ldoce": [{"name": "LDOCE.db", "path": "ldoce.db", "subdir": "ldoce"}],
    }

    calls: list[str] = []

    async def _lookup_source_entry(source, word, word_lower, source_db):
        calls.append(f"{source}:{source_db['name']}:{word}:{word_lower}")
        if source == "collins":
            return b"<html><head></head><body>collins</body></html>"
        return b"<html><head></head><body>ldoce</body></html>"

    monkeypatch.setattr(backend, "_lookup_source_entry", _lookup_source_entry)
    html = await backend.lookup_html("collins", "mucus")

    assert "collins" in html
    assert calls == ["collins:Collins.db:mucus:mucus"]


@pytest.mark.asyncio
async def test_lookup_collins_deduplicates_inflight_requests(monkeypatch):
    from app.services.dictionary.query_service import LocalDictionaryQueryService

    class _Backend:
        def __init__(self):
            self.call_count = 0

        async def lookup_html(self, source, word):
            self.call_count += 1
            await asyncio.sleep(0.01)
            return """
            <html><head></head><body>
            <div class='word_entry'><span class='word_key'>mucus</span></div>
            <div class='collins_content'><div class='hom'><div class='sense'><div class='def'>sticky liquid</div></div></div></div>
            </body></html>
            """

    service = LocalDictionaryQueryService(backend=_Backend())

    first, second = await asyncio.gather(
        service.lookup_collins("mucus"),
        service.lookup_collins("mucus"),
    )

    assert first.found is True
    assert second.found is True
    assert service._backend.call_count == 1


@pytest.mark.asyncio
async def test_lookup_ldoce_uses_source_scoped_cache(monkeypatch):
    from app.services.dictionary.query_service import LocalDictionaryQueryService

    class _Backend:
        def __init__(self):
            self.calls: list[tuple[str, str]] = []

        async def lookup_html(self, source, word):
            self.calls.append((source, word))
            if source == "collins":
                return "<html><head></head><body><div class='word_entry'><span class='word_key'>mucus</span></div><div class='collins_content'><div class='hom'><div class='sense'><div class='def'>sticky liquid</div></div></div></div></body></html>"
            return "<html><body><span class='entry'><span class='entryhead'><span class='hwd'>mucus</span><span class='pos'>noun</span></span><span class='sense'><span class='DEF'>sticky liquid</span></span></span></body></html>"

    service = LocalDictionaryQueryService(backend=_Backend())

    await service.lookup_ldoce("mucus")
    await service.lookup_collins("mucus")

    assert service._backend.calls == [("ldoce", "mucus"), ("collins", "mucus")]


@pytest.mark.asyncio
async def test_lookup_collins_follows_cross_reference_when_entry_has_no_senses(
    monkeypatch,
):
    from app.services.dictionary.collins_parser import collins_parser
    from app.services.dictionary.query_service import LocalDictionaryQueryService

    class _Backend:
        async def lookup_html(self, source, word):
            if word == "alias":
                return "<html><head></head><body><div class='word_entry'><span class='word_key'>alias</span></div></body></html>"
            return "<html><head></head><body><div class='word_entry'><span class='word_key'>base</span></div><div class='collins_content'><div class='collins_en_cn example'><div class='caption hide_cn'><span class='num'>1.</span></div><div class='st'><span class='def_cn cn_before'>[cn]</span><span class='def_en'>base definition</span></div></div></div></body></html>"

    monkeypatch.setattr(
        collins_parser, "_extract_cross_reference", lambda _soup: "base"
    )
    monkeypatch.setattr(
        collins_parser,
        "parse",
        lambda html, word, include_raw_html=False: (
            CollinsWord(
                word=word,
                found=True,
                entry=CollinsEntry(
                    headword="base",
                    senses=[CollinsSense(index=1, definition="base definition")],
                ),
            )
            if word == "base"
            else CollinsWord(
                word=word,
                found=True,
                entry=CollinsEntry(headword=word, senses=[]),
            )
        ),
    )

    service = LocalDictionaryQueryService(backend=_Backend())
    result = await service.lookup_collins("alias")

    assert result.found is True
    assert result.entry is not None
    assert result.entry.headword == "base"
    assert len(result.entry.senses) > 0
