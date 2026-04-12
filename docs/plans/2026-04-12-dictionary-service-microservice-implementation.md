# Dictionary Service Microservice Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a standalone dictionary microservice under `apps/services/dictionary-service/` and switch the main backend to consume it through the existing remote query-service interface.

**Architecture:** The new microservice will be a narrow FastAPI app that owns dictionary lookup, parsing, caching, and health/security boundaries. The main backend will keep using `DictionaryQueryService`, but remote mode will now target the standalone service instead of local in-process lookup.

**Tech Stack:** FastAPI, Python asyncio, httpx, aiosqlite, pytest, pytest-asyncio, uvicorn

---

### Task 1: Scaffold the standalone service package

**Files:**

- Create: `apps/services/dictionary-service/dictionary_service/__init__.py`
- Create: `apps/services/dictionary-service/dictionary_service/main.py`
- Create: `apps/services/dictionary-service/dictionary_service/app_factory.py`
- Create: `apps/services/dictionary-service/dictionary_service/config.py`
- Create: `apps/services/dictionary-service/dictionary_service/api/__init__.py`
- Create: `apps/services/dictionary-service/dictionary_service/api/router.py`
- Create: `apps/services/dictionary-service/dictionary_service/api/routers/__init__.py`
- Test: `tests/test_dictionary_microservice_app.py`

**Step 1: Write the failing test**

Add a test that imports `create_app` from the new service package.

```python
def test_dictionary_microservice_app_factory_exists():
    from apps.dictionary-service.app.app_factory import create_app

    assert create_app is not None
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_microservice_app.py::test_dictionary_microservice_app_factory_exists -v`
Expected: FAIL with import error because the service package does not exist yet.

**Step 3: Write minimal implementation**

Create the new package and minimal FastAPI factory structure:

- `create_app()` returns a FastAPI instance
- `main.py` exposes `app = create_app()`
- `api/router.py` exposes a service router object, even if initially empty

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_microservice_app.py::test_dictionary_microservice_app_factory_exists -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 2: Add standalone service configuration

**Files:**

- Modify: `apps/services/dictionary-service/dictionary_service/config.py`
- Test: `tests/test_dictionary_microservice_app.py`

**Step 1: Write the failing test**

Add a config test that verifies the service exposes settings for:

- dictionary base dir
- API key
- host/port-friendly runtime config

```python
def test_dictionary_microservice_settings_have_required_fields():
    from apps.dictionary-service.app.config import Settings

    settings = Settings()
    assert hasattr(settings, "DICTIONARY_BASE_DIR")
    assert hasattr(settings, "DICTIONARY_SERVICE_API_KEY")
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_microservice_app.py::test_dictionary_microservice_settings_have_required_fields -v`
Expected: FAIL because the settings model is incomplete.

**Step 3: Write minimal implementation**

Add a small service-local settings model with:

- `DICTIONARY_BASE_DIR`
- `DICTIONARY_SERVICE_API_KEY`
- optional timeout/cache-related settings if needed now

Keep this config independent from unrelated main-backend settings.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_microservice_app.py::test_dictionary_microservice_settings_have_required_fields -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 3: Move service-local dictionary query implementation into the microservice

**Files:**

- Create: `apps/services/dictionary-service/dictionary_service/services/query_service.py`
- Create: `apps/services/dictionary-service/dictionary_service/services/sqlite_backend.py`
- Test: `tests/test_dictionary_microservice_query_service.py`

**Step 1: Write the failing test**

Add tests that verify the standalone service can construct a local query service and perform source-aware lookup using the same contract as the main backend.

```python
def test_dictionary_microservice_query_service_exists():
    from apps.dictionary-service.app.services.query_service import LocalDictionaryQueryService

    assert LocalDictionaryQueryService is not None
```

Add one async test for source-aware backend metadata loading.

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_microservice_query_service.py::test_dictionary_microservice_query_service_exists -v`
Expected: FAIL because these modules do not exist yet.

**Step 3: Write minimal implementation**

Port the in-process local query-service logic into the standalone service package.

Requirements:

- keep source-aware Collins/LDOCE lookup
- keep `include_raw_html`
- keep cache and single-flight behavior
- keep per-request SQLite connection behavior

Do not create a second, diverging parser implementation. Reuse existing parser/schema modules from the repository.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_microservice_query_service.py::test_dictionary_microservice_query_service_exists -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 4: Add dictionary API routes to the microservice

**Files:**

- Create: `apps/services/dictionary-service/dictionary_service/api/routers/dictionary.py`
- Modify: `apps/services/dictionary-service/dictionary_service/api/router.py`
- Modify: `apps/services/dictionary-service/dictionary_service/app_factory.py`
- Test: `tests/test_dictionary_microservice_routes.py`

**Step 1: Write the failing test**

Add route tests for:

- `GET /api/dictionary/collins/{word}`
- `GET /api/dictionary/ldoce/{word}`

```python
@pytest.mark.asyncio
async def test_dictionary_microservice_collins_route_returns_schema(async_client):
    response = await async_client.get("/api/dictionary/collins/mucus")
    assert response.status_code == 200
    assert "found" in response.json()
```

Use dependency monkeypatching to isolate the query service.

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_microservice_routes.py::test_dictionary_microservice_collins_route_returns_schema -v`
Expected: FAIL because the route does not exist yet.

**Step 3: Write minimal implementation**

Implement dictionary routes that:

- call the standalone local query service
- accept `include_raw_html`
- return `CollinsWord` and `LDOCEWord`

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_microservice_routes.py::test_dictionary_microservice_collins_route_returns_schema -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 5: Add health and API-key security to the microservice

**Files:**

- Create: `apps/services/dictionary-service/dictionary_service/security.py`
- Modify: `apps/services/dictionary-service/dictionary_service/api/routers/dictionary.py`
- Modify: `apps/services/dictionary-service/dictionary_service/app_factory.py`
- Test: `tests/test_dictionary_microservice_routes.py`

**Step 1: Write the failing test**

Add tests that verify:

- `GET /healthz` succeeds without auth
- dictionary routes reject missing or wrong `X-Dictionary-Service-Key` when configured
- dictionary routes allow requests with the correct key

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_microservice_routes.py::test_dictionary_microservice_route_rejects_missing_api_key -v`
Expected: FAIL because auth guard does not exist yet.

**Step 3: Write minimal implementation**

Implement:

- unauthenticated health route
- simple header-based key validation for dictionary routes when configured

Keep the security model small and internal-service oriented.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_microservice_routes.py::test_dictionary_microservice_route_rejects_missing_api_key -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 6: Make the main backend remote client fully target the new microservice

**Files:**

- Modify: `app/services/dictionary/remote_query_service.py`
- Modify: `app/services/dictionary/query_service.py`
- Test: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add or refine tests to verify:

- `RemoteDictionaryQueryService` uses the expected standalone service URLs
- API key header is forwarded
- `include_raw_html=true` is forwarded as query params

**Step 2: Run test to verify it fails if needed**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_remote_query_service_fetches_structured_response -v`
Expected: FAIL only if the client does not match the standalone service contract.

**Step 3: Write minimal implementation**

Adjust remote client details only as needed to match the new standalone service routes.

Do not change public caller contracts in the main backend.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_remote_query_service_fetches_structured_response -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 7: Add remote-mode integration coverage in the main backend

**Files:**

- Modify: `tests/test_inspect_router.py`
- Modify: `tests/test_content_feeder.py`
- Modify: `tests/test_context_service.py`
- Modify: `tests/test_agent_functions_activity_query_unit.py`
- Modify: `tests/test_aui_incremental_vocab.py` if needed

**Step 1: Write the failing test**

Add focused tests that prove these callers still behave correctly when the query-service dependency is remote-backed or abstracted behind the existing service seam.

The tests should continue monkeypatching `dictionary_query_service` rather than storage internals.

**Step 2: Run test to verify it fails if needed**

Run one focused test per caller after tightening expectations.

**Step 3: Write minimal implementation**

Only adjust callers if a remaining local assumption leaked through.

**Step 4: Run test to verify it passes**

Run the affected focused tests again.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 8: Add service startup and smoke-test documentation hooks

**Files:**

- Modify: `docs/plans/2026-04-12-dictionary-service-microservice-design.md`
- Optional Create: `apps/services/dictionary-service/README.md`
- Optional Create: `apps/services/dictionary-service/pyproject.toml` or package metadata file if needed by repo conventions
- Test: no new automated test required if pure docs, otherwise add config/import tests

**Step 1: Write the failing test if code/config is introduced**

If a packaging/config file is required for service startup, add an import or bootstrap smoke test first.

**Step 2: Run test to verify it fails**

Run the focused smoke test only if code/config was introduced.

**Step 3: Write minimal implementation**

Document:

- how to run the service locally
- required env vars
- example remote-mode config for the main backend

**Step 4: Run test to verify it passes**

Run any smoke test added in step 1.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 9: Run standalone-service test suite

**Files:**

- Test: `tests/test_dictionary_microservice_app.py`
- Test: `tests/test_dictionary_microservice_query_service.py`
- Test: `tests/test_dictionary_microservice_routes.py`

**Step 1: Run focused standalone-service tests**

Run:

```bash
uv run pytest tests/test_dictionary_microservice_app.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py -v
```

Expected: PASS.

**Step 2: Fix only the minimal failing behavior if needed**

Rerun the same focused suite after each fix.

**Step 3: Commit**

Do not commit unless explicitly requested by the user.

### Task 10: Run end-to-end regression with remote-mode readiness

**Files:**

- Test: `tests/test_dictionary_query_service_unit.py`
- Test: `tests/test_dictionary_router_unit.py`
- Test: `tests/test_dictionary_service_unit.py`
- Test: `tests/test_dictionary.py`
- Test: `tests/test_inspect_router.py`
- Test: `tests/test_content_feeder.py`
- Test: `tests/test_context_service.py`
- Test: `tests/test_agent_functions_activity_query_unit.py`
- Test: `tests/test_aui_incremental_vocab.py`
- Test: `tests/test_app_factory_unit.py`

**Step 1: Run comprehensive regression suite**

Run:

```bash
uv run pytest tests/test_dictionary_microservice_app.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py tests/test_dictionary_query_service_unit.py tests/test_dictionary_router_unit.py tests/test_dictionary_service_unit.py tests/test_dictionary.py tests/test_inspect_router.py tests/test_content_feeder.py tests/test_context_service.py tests/test_agent_functions_activity_query_unit.py tests/test_aui_incremental_vocab.py tests/test_app_factory_unit.py -v
```

Expected: PASS.

**Step 2: Record verification evidence**

Capture which suites passed and note any residual deployment-only risks, such as container mount configuration or runtime service discovery.

**Step 3: Commit**

Do not commit unless explicitly requested by the user.
