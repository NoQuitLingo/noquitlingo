from __future__ import annotations

from pathlib import Path
import sys

import pytest


SERVICE_ROOT = (
    Path(__file__).resolve().parents[1] / "apps" / "services" / "dictionary-service"
)
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))


def test_dictionary_microservice_query_service_exists():
    from dictionary_service.services.query_service import LocalDictionaryQueryService
    from packages.python.lumoralingo_dictionary.parsers.collins import collins_parser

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
