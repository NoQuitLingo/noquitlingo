from __future__ import annotations

import pytest


def test_dictionary_microservice_query_service_exists():
    from dictionary_service.services.query_service import SourceDictionaryQueryService
    from lumoralingo_dictionary.parsers.collins import collins_parser

    assert SourceDictionaryQueryService is not None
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
async def test_dictionary_service_delegates_source_lookup():
    from dictionary_service.services.query_service import SourceDictionaryQueryService
    from lumoralingo_dictionary.schemas.artifact import DictionaryLookupResponse
    from lumoralingo_dictionary.schemas.entry import (
        DictionaryDefinition,
        DictionaryEntry,
    )

    class _Registry:
        def __init__(self):
            self.calls: list[tuple[str, str]] = []

        async def lookup(self, source_id, word):
            self.calls.append((source_id, word))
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

    registry = _Registry()
    service = SourceDictionaryQueryService(registry=registry)

    [result] = await service.lookup_sources("mucus", ["free_ecdict"])

    assert result.found is True
    assert result.source_id == "free_ecdict"
    assert registry.calls == [("free_ecdict", "mucus")]
