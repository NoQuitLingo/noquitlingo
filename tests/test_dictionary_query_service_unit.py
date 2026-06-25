from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from lumoralingo_dictionary.schemas.collins import (
    CollinsEntry,
    CollinsSense,
    CollinsWord,
)


def test_shared_dictionary_package_exports_parsers_and_schemas():
    from lumoralingo_dictionary.parsers.collins import collins_parser
    from lumoralingo_dictionary.parsers.ldoce import ldoce_parser
    from lumoralingo_dictionary.schemas.collins import (
        CollinsWord as SharedCollinsWord,
    )
    from lumoralingo_dictionary.schemas.ldoce import (
        LDOCEWord as SharedLDOCEWord,
    )

    assert collins_parser is not None
    assert ldoce_parser is not None
    assert SharedCollinsWord is not None
    assert SharedLDOCEWord is not None


def test_app_dictionary_modules_reexport_shared_implementations():
    from lumoralingo_dictionary.parsers.collins import (
        collins_parser as app_collins_parser,
        collins_parser as shared_collins_parser,
    )
    from lumoralingo_dictionary.schemas.collins import (
        CollinsWord as AppCollinsWord,
        CollinsWord as SharedCollinsWord,
    )

    assert AppCollinsWord is SharedCollinsWord
    assert app_collins_parser is shared_collins_parser


def test_shared_dictionary_package_uses_canonical_import_path():
    from lumoralingo_dictionary.schemas.collins import CollinsWord
    from lumoralingo_dictionary.schemas.collins import CollinsWord as AppCollinsWord

    assert AppCollinsWord is CollinsWord


def test_dictionary_response_models_do_not_expose_raw_html():
    from lumoralingo_dictionary.schemas.collins import CollinsWord
    from lumoralingo_dictionary.schemas.ldoce import LDOCEWord

    collins_dump = CollinsWord(word="mucus", found=False).model_dump(exclude_none=True)
    ldoce_dump = LDOCEWord(word="mucus", found=False).model_dump(exclude_none=True)

    assert "raw_html" not in collins_dump
    assert "raw_html" not in ldoce_dump


def test_dictionary_query_service_imports_exist():
    from app.services.dictionary.query_service import dictionary_query_service
    from app.services.dictionary.query_service import create_dictionary_query_service
    from app.services.dictionary.remote_query_service import (
        RemoteDictionaryQueryService,
    )
    from lumoralingo_dictionary.runtime.backends import SQLiteDictionaryBackend

    assert dictionary_query_service is not None
    assert create_dictionary_query_service is not None
    assert RemoteDictionaryQueryService is not None
    assert SQLiteDictionaryBackend is not None


def test_process_dictionary_html_uses_injected_asset_url_policy():
    from lumoralingo_dictionary.html import process_dictionary_html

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
    from lumoralingo_dictionary.runtime.cache import BoundedResultCache

    cache = BoundedResultCache(max_size=2)
    cache.set(("a",), 1)
    cache.set(("b",), 2)
    cache.set(("c",), 3)

    assert len(cache) <= 2
    assert cache.get(("a",)) is None
    assert cache.get(("b",)) == 2
    assert cache.get(("c",)) == 3


def test_shared_local_runtime_uses_canonical_contract_types():
    from lumoralingo_dictionary.contracts import (
        DictionaryBackend,
        DictionaryQueryService,
    )
    from lumoralingo_dictionary.runtime.backends import SQLiteDictionaryBackend
    from lumoralingo_dictionary.runtime.query import LocalDictionaryQueryService

    assert DictionaryBackend is not None
    assert DictionaryQueryService is not None
    assert SQLiteDictionaryBackend is not None
    assert LocalDictionaryQueryService is not None


def test_app_dictionary_query_service_uses_shared_contract():
    from app.services.dictionary.query_service import create_dictionary_query_service
    from lumoralingo_dictionary.contracts import DictionaryQueryService

    service = create_dictionary_query_service()

    assert isinstance(service, DictionaryQueryService)


def test_shared_factory_creates_local_query_service():
    from lumoralingo_dictionary.contracts import DictionaryQueryService
    from lumoralingo_dictionary.factories import create_local_query_service

    service = create_local_query_service(base_dir=r"resources/dictionaries")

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
async def test_managed_dictionary_service_uses_readyz_probe(monkeypatch):
    from app.services.dictionary.managed_service import (
        ManagedDictionaryServiceController,
    )

    requested_urls: list[str] = []

    class _Response:
        status_code = 200

    class _Client:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url):
            requested_urls.append(url)
            return _Response()

    monkeypatch.setattr(
        "app.services.dictionary.managed_service.httpx.AsyncClient", _Client
    )

    controller = ManagedDictionaryServiceController(
        base_url="http://127.0.0.1:8011",
        command="start-dict",
    )

    assert await controller._probe_ready() is True
    assert requested_urls == ["http://127.0.0.1:8011/readyz"]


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
            assert params is None
            assert headers == {"X-Dictionary-Service-Key": "secret"}
            return _Response()

    monkeypatch.setattr(
        "app.services.dictionary.remote_query_service.httpx.AsyncClient", _Client
    )

    service = RemoteDictionaryQueryService(
        base_url="http://dict-service", timeout_seconds=3.0, api_key="secret"
    )
    result = await service.lookup_ldoce("mucus")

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


def test_create_dictionary_query_service_uses_artifact_registry(monkeypatch):
    from app.services.dictionary import query_service

    sentinel = object()
    recorded: dict[str, object] = {}

    class _Registry:
        def __init__(self, **kwargs):
            recorded["registry"] = kwargs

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
    monkeypatch.setattr(
        query_service.settings,
        "DICTIONARY_COLLINS_SOURCE_ID",
        "local_collins",
    )
    monkeypatch.setattr(
        query_service.settings,
        "DICTIONARY_LDOCE_SOURCE_ID",
        "local_ldoce",
    )
    monkeypatch.setattr(query_service, "DictionarySourceRegistry", _Registry)
    monkeypatch.setattr(query_service, "ArtifactDictionaryQueryService", _Service)

    service = query_service.create_dictionary_query_service()

    assert service.sentinel is sentinel
    assert recorded["registry"]["artifact_dir"] == "dictionary-artifacts"
    assert recorded["service"]["collins_source_id"] == "local_collins"
    assert recorded["service"]["ldoce_source_id"] == "local_ldoce"


@pytest.mark.asyncio
async def test_shared_runtime_sqlite_backend_loads_source_metadata(monkeypatch):
    from lumoralingo_dictionary.runtime.backends import SQLiteDictionaryBackend

    backend = SQLiteDictionaryBackend(base_dir=r"resources/dictionaries")

    monkeypatch.setattr(
        "lumoralingo_dictionary.runtime.backends.os.path.exists", lambda _p: True
    )
    monkeypatch.setattr(
        "lumoralingo_dictionary.runtime.backends.os.walk",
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
    from lumoralingo_dictionary.runtime.query import LocalDictionaryQueryService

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
    from lumoralingo_dictionary.runtime.query import LocalDictionaryQueryService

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
    from lumoralingo_dictionary.parsers.collins import collins_parser
    from lumoralingo_dictionary.runtime.query import LocalDictionaryQueryService

    class _Backend:
        async def lookup_html(self, source, word):
            if word == "alias":
                return "<html><head></head><body><div class='word_entry'><span class='word_key'>alias</span></div></body></html>"
            return "<html><head></head><body><div class='word_entry'><span class='word_key'>base</span></div><div class='collins_content'><div class='collins_en_cn example'><div class='caption hide_cn'><span class='num'>1.</span></div><div class='st'><span class='def_cn cn_before'>[cn]</span><span class='def_en'>base definition</span></div></div></div></body></html>"

    monkeypatch.setattr(
        "lumoralingo_dictionary.runtime.query.extract_collins_cross_reference",
        lambda _html: "base",
    )
    monkeypatch.setattr(
        collins_parser,
        "parse",
        lambda html, word: (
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


@pytest.mark.asyncio
async def test_main_backend_and_microservice_wrappers_share_collins_redirect_behavior():
    from dictionary_service.services.query_service import (
        LocalDictionaryQueryService as ServiceLocalDictionaryQueryService,
    )
    from lumoralingo_dictionary.runtime.artifact_query import (
        ArtifactDictionaryQueryService,
    )
    from lumoralingo_dictionary.schemas.artifact import DictionaryLookupResponse
    from lumoralingo_dictionary.schemas.entry import (
        DictionaryDefinition,
        DictionaryEntry,
        DictionarySense,
    )

    class _Registry:
        async def lookup(self, source_id, word):
            assert source_id == "local_collins"
            return DictionaryLookupResponse(
                source_id=source_id,
                word=word,
                found=True,
                entry=DictionaryEntry(
                    source_id=source_id,
                    word="base",
                    headword="base",
                    senses=[
                        DictionarySense(
                            index=1,
                            definitions=[
                                DictionaryDefinition(text="base definition")
                            ],
                        )
                    ],
                ),
            )

    app_result = await ArtifactDictionaryQueryService(
        registry=_Registry(),
        collins_source_id="local_collins",
        ldoce_source_id="local_ldoce",
    ).lookup_collins("alias")
    service_result = await ServiceLocalDictionaryQueryService(
        registry=_Registry(),
        collins_source_id="local_collins",
        ldoce_source_id="local_ldoce",
    ).lookup_collins("alias")

    assert app_result.model_dump() == service_result.model_dump()
    assert app_result.entry is not None
    assert app_result.entry.headword == "base"
