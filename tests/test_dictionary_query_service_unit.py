from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
import pytest


def test_shared_dictionary_package_exports_parsers_and_schemas():
    from noquitlingo_dictionary.parsers.collins import collins_parser
    from noquitlingo_dictionary.parsers.ldoce import ldoce_parser
    from noquitlingo_dictionary.schemas.collins import (
        CollinsWord as SharedCollinsWord,
    )
    from noquitlingo_dictionary.schemas.ldoce import (
        LDOCEWord as SharedLDOCEWord,
    )

    assert collins_parser is not None
    assert ldoce_parser is not None
    assert SharedCollinsWord is not None
    assert SharedLDOCEWord is not None


def test_app_dictionary_modules_use_canonical_import_path():
    from noquitlingo_dictionary.parsers.collins import (
        collins_parser as app_collins_parser,
        collins_parser as shared_collins_parser,
    )
    from noquitlingo_dictionary.schemas.collins import (
        CollinsWord as AppCollinsWord,
        CollinsWord as SharedCollinsWord,
    )

    assert AppCollinsWord is SharedCollinsWord
    assert app_collins_parser is shared_collins_parser


def test_dictionary_response_models_do_not_expose_raw_html():
    from noquitlingo_dictionary.schemas.collins import CollinsWord
    from noquitlingo_dictionary.schemas.ldoce import LDOCEWord

    collins_dump = CollinsWord(word="mucus", found=False).model_dump(exclude_none=True)
    ldoce_dump = LDOCEWord(word="mucus", found=False).model_dump(exclude_none=True)

    assert "raw_html" not in collins_dump
    assert "raw_html" not in ldoce_dump


def test_dictionary_query_service_imports_exist():
    from app.services.dictionary.query_service import create_dictionary_query_service
    from app.services.dictionary.query_service import dictionary_query_service
    from app.services.dictionary.remote_query_service import (
        RemoteDictionaryQueryService,
    )
    from noquitlingo_dictionary.runtime.artifact_query import (
        ArtifactDictionaryQueryService,
    )
    from noquitlingo_dictionary.runtime.backends import SQLiteDictionaryBackend

    assert dictionary_query_service is not None
    assert create_dictionary_query_service is not None
    assert RemoteDictionaryQueryService is not None
    assert ArtifactDictionaryQueryService is not None
    assert SQLiteDictionaryBackend is not None


def test_process_dictionary_html_uses_injected_asset_url_policy():
    from noquitlingo_dictionary.html import process_dictionary_html

    html = "<html><head></head><body><img src='foo.png'><link href='style.css'></body></html>"
    result = process_dictionary_html(
        html,
        dict_name="Collins.db",
        subdir="collins",
        resource_url_builder=lambda path: f"/custom/resource/{path}",
        asset_url_builder=lambda path, subdir: f"/custom/assets/{subdir}/{path}",
    )

    assert "/custom/resource/foo.png" in result
    assert "/custom/assets/collins/style.css" in result


def test_shared_runtime_cache_respects_max_size():
    from noquitlingo_dictionary.runtime.cache import BoundedResultCache

    cache = BoundedResultCache(max_size=2)
    cache.set(("a",), 1)
    cache.set(("b",), 2)
    cache.set(("c",), 3)

    assert len(cache) <= 2
    assert cache.get(("a",)) is None
    assert cache.get(("b",)) == 2
    assert cache.get(("c",)) == 3


def test_shared_local_runtime_uses_canonical_contract_types():
    from noquitlingo_dictionary.contracts import (
        DictionaryBackend,
        DictionaryQueryService,
    )
    from noquitlingo_dictionary.runtime.artifact_query import (
        ArtifactDictionaryQueryService,
    )
    from noquitlingo_dictionary.runtime.backends import SQLiteDictionaryBackend

    assert DictionaryBackend is not None
    assert DictionaryQueryService is not None
    assert SQLiteDictionaryBackend is not None
    assert ArtifactDictionaryQueryService is not None


def test_app_dictionary_query_service_uses_shared_contract():
    from app.services.dictionary.query_service import create_dictionary_query_service
    from noquitlingo_dictionary.contracts import DictionaryQueryService

    service = create_dictionary_query_service()

    assert isinstance(service, DictionaryQueryService)


def test_dictionary_runtime_defaults_support_managed_remote_mode():
    from app.config import Settings

    settings = Settings()

    assert settings.DICTIONARY_QUERY_MODE == "remote"
    assert settings.DICTIONARY_SERVICE_MANAGED is True
    assert settings.DICTIONARY_SERVICE_BASE_URL == "http://127.0.0.1:8011"


@pytest.mark.asyncio
async def test_managed_dictionary_service_reuses_existing_process(monkeypatch):
    from app.services.dictionary.managed_service import (
        ManagedDictionaryServiceController,
    )

    controller = ManagedDictionaryServiceController(
        base_url="http://127.0.0.1:8011",
        command="start-dict",
    )
    spawned: list[str] = []

    async def _probe_ready():
        return True

    async def _spawn_process():
        spawned.append("spawn")

    monkeypatch.setattr(controller, "_probe_ready", _probe_ready)
    monkeypatch.setattr(controller, "_spawn_process", _spawn_process)

    await controller.start_if_needed()

    assert spawned == []
    assert controller.started_by_controller is False


@pytest.mark.asyncio
async def test_managed_dictionary_service_uses_readyz_probe(monkeypatch, tmp_path):
    from app.core.outbound_tls import verified_env_tls_context
    from app.services.dictionary.managed_service import (
        ManagedDictionaryServiceController,
    )

    monkeypatch.delenv("SSL_CERT_FILE", raising=False)
    monkeypatch.setenv("SSL_CERT_DIR", str(tmp_path))
    context = verified_env_tls_context()
    get = AsyncMock(return_value=httpx.Response(200))
    monkeypatch.setattr(httpx.AsyncClient, "get", get)
    factory = Mock(wraps=httpx.AsyncClient)
    monkeypatch.setattr(httpx, "AsyncClient", factory)

    controller = ManagedDictionaryServiceController(
        base_url="http://127.0.0.1:8011",
        command="start-dict",
    )

    assert await controller._probe_ready() is True
    get.assert_awaited_once_with("http://127.0.0.1:8011/readyz")
    factory.assert_called_once_with(timeout=1.0, verify=context, trust_env=True)


@pytest.mark.asyncio
async def test_managed_dictionary_service_spawns_and_stops_owned_process(monkeypatch):
    from app.services.dictionary.managed_service import (
        ManagedDictionaryServiceController,
    )

    process = SimpleNamespace(terminated=False, killed=False)

    def _terminate():
        process.terminated = True

    def _kill():
        process.killed = True

    process.terminate = _terminate
    process.kill = _kill

    controller = ManagedDictionaryServiceController(
        base_url="http://127.0.0.1:8011",
        command="start-dict",
    )

    probe_results = iter([False, True])

    async def _probe_ready():
        return next(probe_results)

    async def _spawn_process():
        controller._process = process

    async def _wait_for_exit(_process, timeout_seconds=5.0):
        return None

    monkeypatch.setattr(controller, "_probe_ready", _probe_ready)
    monkeypatch.setattr(controller, "_spawn_process", _spawn_process)
    monkeypatch.setattr(controller, "_wait_for_exit", _wait_for_exit)

    await controller.start_if_needed()
    await controller.stop()

    assert controller.started_by_controller is True
    assert process.terminated is True


@pytest.mark.asyncio
async def test_managed_dictionary_service_skips_non_loopback_base_url():
    from app.services.dictionary.managed_service import (
        ManagedDictionaryServiceController,
    )

    controller = ManagedDictionaryServiceController(
        base_url="http://dictionary-service:8011",
        command="start-dict",
    )

    assert controller.should_manage_locally() is False


@pytest.mark.asyncio
async def test_remote_query_service_fetches_structured_source_response(monkeypatch):
    from app.services.dictionary.remote_query_service import (
        RemoteDictionaryQueryService,
    )

    class _Response:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "source_id": "free_ecdict",
                "word": "mucus",
                "found": True,
                "entry": None,
            }

    class _Client:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def get(self, url, headers=None):
            assert (
                url
                == "http://dict-service/api/dictionary/sources/free_ecdict/lookup/mucus"
            )
            assert headers == {"X-Dictionary-Service-Key": "secret"}
            return _Response()

    monkeypatch.setattr(
        "app.services.dictionary.remote_query_service.httpx.AsyncClient", _Client
    )

    service = RemoteDictionaryQueryService(
        base_url="http://dict-service", timeout_seconds=3.0, api_key="secret"
    )
    result = await service.lookup_source("free_ecdict", "mucus")

    assert result.found is True
    assert result.source_id == "free_ecdict"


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


def test_create_dictionary_query_service_uses_artifact_registry(monkeypatch):
    from app.services.dictionary import query_service

    sentinel = object()
    recorded: dict[str, object] = {}

    class _Registry:
        def __init__(self, **kwargs):
            recorded["registry_kwargs"] = kwargs
            recorded["registry_instance"] = self

    class _Service:
        def __init__(self, **kwargs):
            recorded["service"] = kwargs
            self.sentinel = sentinel

    monkeypatch.setattr(query_service.settings, "DICTIONARY_QUERY_MODE", "local")
    monkeypatch.setattr(
        query_service.settings,
        "DICTIONARY_ARTIFACTS_DIR",
        "dictionary-artifacts",
    )
    monkeypatch.setattr(query_service, "DictionarySourceRegistry", _Registry)
    monkeypatch.setattr(query_service, "ArtifactDictionaryQueryService", _Service)

    service = query_service.create_dictionary_query_service()

    assert service.sentinel is sentinel
    assert recorded["registry_kwargs"]["artifact_dir"] == "dictionary-artifacts"
    assert recorded["service"] == {"registry": recorded["registry_instance"]}


@pytest.mark.asyncio
async def test_shared_runtime_sqlite_backend_loads_source_metadata(monkeypatch):
    from noquitlingo_dictionary.runtime.backends import SQLiteDictionaryBackend

    backend = SQLiteDictionaryBackend(base_dir=r"resources/dictionaries")

    monkeypatch.setattr(
        "noquitlingo_dictionary.runtime.backends.os.path.exists", lambda _p: True
    )
    monkeypatch.setattr(
        "noquitlingo_dictionary.runtime.backends.os.walk",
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
async def test_sqlite_backend_loads_source_metadata_without_shared_connections(
    monkeypatch,
):
    from app.services.dictionary.sqlite_backend import SQLiteDictionaryBackend
    from noquitlingo_dictionary.runtime import backends

    backend = SQLiteDictionaryBackend(base_dir=r"resources/dictionaries")

    monkeypatch.setattr(backends.os.path, "exists", lambda _p: True)
    monkeypatch.setattr(
        backends.os,
        "walk",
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
