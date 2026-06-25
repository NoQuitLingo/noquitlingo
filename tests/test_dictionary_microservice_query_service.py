from __future__ import annotations

import logging

import pytest


def test_dictionary_microservice_query_service_exists():
    from dictionary_service.services.query_service import LocalDictionaryQueryService
    from lumoralingo_dictionary.parsers.collins import collins_parser

    assert LocalDictionaryQueryService is not None
    assert collins_parser is not None


@pytest.mark.asyncio
async def test_dictionary_microservice_backend_loads_source_metadata(monkeypatch):
    from dictionary_service.services.sqlite_backend import SQLiteDictionaryBackend

    backend = SQLiteDictionaryBackend(base_dir=r"resources/dictionaries")

    monkeypatch.setattr(
        "dictionary_service.services.sqlite_backend.os.path.exists", lambda _p: True
    )
    monkeypatch.setattr(
        "dictionary_service.services.sqlite_backend.os.walk",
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
async def test_shared_runtime_query_service_logs_lookup_outcome(caplog):
    from lumoralingo_dictionary.runtime.query import LocalDictionaryQueryService

    class _Backend:
        async def lookup_html(self, source, word):
            assert source == "collins"
            assert word == "mucus"
            return (
                "<html><head></head><body>"
                "<div class='word_entry'><span class='word_key'>mucus</span></div>"
                "<div class='collins_content'><div class='hom'><div class='sense'>"
                "<div class='def'>sticky liquid</div>"
                "</div></div></div></body></html>"
            )

    service = LocalDictionaryQueryService(backend=_Backend())

    with caplog.at_level(logging.INFO):
        first = await service.lookup_collins("mucus")
        second = await service.lookup_collins("mucus")

    assert first.found is True
    assert second.found is True
    assert any("dictionary_lookup_complete" in message for message in caplog.messages)
    assert any("dictionary_cache_hit" in message for message in caplog.messages)


@pytest.mark.asyncio
async def test_dictionary_service_logs_lookup_outcome(caplog):
    from dictionary_service.services.query_service import LocalDictionaryQueryService
    from lumoralingo_dictionary.schemas.artifact import DictionaryLookupResponse
    from lumoralingo_dictionary.schemas.entry import DictionaryDefinition, DictionaryEntry

    class _Registry:
        async def lookup(self, source_id, word):
            assert source_id == "local_collins"
            assert word == "mucus"
            return DictionaryLookupResponse(
                source_id=source_id,
                word=word,
                found=True,
                entry=DictionaryEntry(
                    source_id=source_id,
                    word=word,
                    headword=word,
                    definitions=[DictionaryDefinition(text="sticky liquid")],
                ),
            )

    service = LocalDictionaryQueryService(
        registry=_Registry(),
        collins_source_id="local_collins",
        ldoce_source_id="local_ldoce",
    )

    with caplog.at_level(logging.INFO):
        first = await service.lookup_collins("mucus")
        second = await service.lookup_collins("mucus")

    assert first.found is True
    assert second.found is True
    assert any("dictionary_lookup_complete" in message for message in caplog.messages)
    assert any("dictionary_cache_hit" in message for message in caplog.messages)
