# Dictionary Service Best Practices Optimization Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Harden the dictionary-service architecture into a cleaner long-term shape by formalizing the shared Python package, removing repo-path bootstrap dependencies, tightening service contracts, and improving runtime observability and readiness semantics.

**Architecture:** Keep the current two-process model and existing public response schemas, but stop relying on `packages.python...` imports plus `PYTHONPATH`/`sys.path` bootstrap to glue the runtimes together. The shared dictionary domain should become a first-class installable package, the standalone service should expose probe-friendly health semantics and clearer operational signals, and the main backend, desktop runtime, tests, and deployment config should all consume the same explicit contract.

**Tech Stack:** FastAPI, Pydantic, uv/pyproject packaging, httpx, aiosqlite, pytest, pytest-asyncio, Electron main-process sidecars, Docker Compose

---

## Current State Summary

The repository already completed the functional extraction work:

- Main backend uses `DictionaryQueryService` and supports `local` or `remote` query mode.
- `apps/services/dictionary-service/` exists and exposes `GET /healthz`, `GET /api/dictionary/collins/{word}`, and `GET /api/dictionary/ldoce/{word}`.
- Shared schemas/parsers/helpers live under `packages/python/lumoralingo_dictionary/`.
- Dev mode auto-manages a loopback dictionary service, desktop starts a dictionary sidecar before the backend sidecar, and production compose runs `dictionary-service` as a sibling container.

The main best-practice gaps still visible in code are:

- Shared code is imported as `packages.python.lumoralingo_dictionary...` instead of a normal top-level package import.
- The service and tests still rely on repo-root bootstrap patterns (`PYTHONPATH`, `sys.path.insert`, `_bootstrap.py`) to make imports work.
- `dictionary-service` only exposes `healthz`; readiness is not distinguished from process liveness.
- Service logging is minimal, so performance and cache behavior remain hard to observe.
- There is no dedicated contract-level test suite that locks the remote client and service payloads together.

## Non-Goals

- Do not redesign Collins or LDOCE schema shapes.
- Do not introduce a new frontend API.
- Do not remove local-mode fallback from the main backend in this phase.
- Do not add distributed cache, service discovery, or external metrics infrastructure.

## Implementation Principles

- Prefer the smallest cleanup that removes a class of fragility.
- Keep current runtime topology: backend -> HTTP -> dictionary-service.
- Preserve existing route payloads and query params.
- Add stronger verification before deleting bootstrap compatibility code.
- Keep commits small when executing this plan, but do not commit unless the user explicitly asks.

### Task 1: Formalize `lumoralingo_dictionary` as an installable Python package

**Files:**

- Create: `packages/python/lumoralingo_dictionary/pyproject.toml`
- Modify: `packages/python/lumoralingo_dictionary/__init__.py`
- Modify: `packages/python/lumoralingo_dictionary/parsers/__init__.py`
- Modify: `packages/python/lumoralingo_dictionary/schemas/__init__.py`
- Modify: `pyproject.toml`
- Test: `tests/test_dictionary_shared_package_install.py`

**Step 1: Write the failing test**

Create a focused packaging/import smoke test that proves the shared package can be imported as `lumoralingo_dictionary`, not only through `packages.python...`.

```python
def test_shared_dictionary_package_imports_without_repo_prefixed_module_path():
    from lumoralingo_dictionary.parsers.collins import collins_parser
    from lumoralingo_dictionary.schemas.collins import CollinsWord

    assert collins_parser is not None
    assert CollinsWord is not None
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_shared_package_install.py::test_shared_dictionary_package_imports_without_repo_prefixed_module_path -v`

Expected: FAIL with `ModuleNotFoundError: No module named 'lumoralingo_dictionary'`.

**Step 3: Write minimal implementation**

Add a package-local `pyproject.toml` with a real package name and package discovery rooted at `packages/python/lumoralingo_dictionary`.

Recommended package metadata shape:

```toml
[project]
name = "lumoralingo-dictionary"
version = "0.1.0"
requires-python = ">=3.11"
dependencies = ["beautifulsoup4>=4.14.3", "lxml>=6.0.2", "pydantic>=2"]

[build-system]
requires = ["hatchling>=1.27.0"]
build-backend = "hatchling.build"
```

Then wire the root repo so dev/test environments install this package instead of depending on source-path hacks.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_shared_package_install.py::test_shared_dictionary_package_imports_without_repo_prefixed_module_path -v`

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 2: Replace repo-prefixed imports with package imports

**Files:**

- Modify: `app/api/routers/learning/dictionary.py`
- Modify: `app/models/dictionary/collins_schemas.py`
- Modify: `app/models/dictionary/ldoce_schemas.py`
- Modify: `app/services/dictionary/collins_parser.py`
- Modify: `app/services/dictionary/ldoce_parser.py`
- Modify: `app/services/dictionary/dictionary.py`
- Modify: `app/services/dictionary/query_service.py`
- Modify: `app/services/dictionary/remote_query_service.py`
- Modify: `app/services/dictionary/sqlite_backend.py`
- Modify: `apps/services/dictionary-service/dictionary_service/api/routers/dictionary.py`
- Modify: `apps/services/dictionary-service/dictionary_service/services/query_service.py`
- Modify: `apps/services/dictionary-service/dictionary_service/services/sqlite_backend.py`
- Modify: `packages/python/lumoralingo_dictionary/parsers/collins.py`
- Modify: `packages/python/lumoralingo_dictionary/parsers/ldoce.py`
- Modify: `tests/test_dictionary_query_service_unit.py`
- Modify: `tests/test_dictionary_microservice_query_service.py`
- Modify: `tests/test_dictionary_microservice_routes.py`
- Test: `tests/test_dictionary_query_service_unit.py`
- Test: `tests/test_dictionary_microservice_query_service.py`
- Test: `tests/test_dictionary_microservice_routes.py`

**Step 1: Write the failing test**

Tighten the existing unit tests so they assert the canonical import path is `lumoralingo_dictionary.*`.

```python
def test_shared_dictionary_package_uses_canonical_import_path():
    from lumoralingo_dictionary.schemas.collins import CollinsWord
    from app.models.dictionary.collins_schemas import CollinsWord as AppCollinsWord

    assert AppCollinsWord is CollinsWord
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_shared_dictionary_package_uses_canonical_import_path -v`

Expected: FAIL until all imports are switched over.

**Step 3: Write minimal implementation**

Replace all occurrences of:

```python
from packages.python.lumoralingo_dictionary...
```

with:

```python
from lumoralingo_dictionary...
```

Do this consistently in app code, microservice code, package internals, and tests.

**Step 4: Run test to verify it passes**

Run:

```bash
uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py -v
```

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 3: Remove bootstrap-heavy import wiring from service startup and tests

**Files:**

- Modify: `apps/services/dictionary-service/README.md`
- Modify: `apps/services/dictionary-service/dictionary_service/__init__.py`
- Modify: `apps/services/dictionary-service/dictionary_service/_bootstrap.py`
- Modify: `apps/services/dictionary-service/dictionary_service/main.py`
- Modify: `app/services/dictionary/managed_service.py`
- Modify: `scripts/desktop_sidecar_dictionary.py`
- Modify: `tests/test_dictionary_microservice_app.py`
- Modify: `tests/test_dictionary_microservice_query_service.py`
- Modify: `tests/test_dictionary_microservice_routes.py`
- Test: `tests/test_dictionary_microservice_app.py`

**Step 1: Write the failing test**

Add or tighten a test that proves the microservice can be imported without ad-hoc `sys.path.insert(...)` in the test file itself.

```python
def test_dictionary_microservice_app_imports_without_manual_sys_path_mutation():
    from dictionary_service.app_factory import create_app

    assert create_app is not None
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_microservice_app.py::test_dictionary_microservice_app_imports_without_manual_sys_path_mutation -v`

Expected: FAIL if the test still depends on local `sys.path` surgery.

**Step 3: Write minimal implementation**

Use one explicit runtime rule instead of multiple hacks:

- The shared package is installed normally.
- The dictionary service package is importable because its service root is intentionally added via launcher/runtime configuration.
- Tests should set this up once via repo test config or a shared fixture, not inline in every file.

Keep `_bootstrap.py` only if the packaged sidecar still requires it after verification; otherwise remove or narrow it to one documented launcher path.

**Step 4: Run test to verify it passes**

Run:

```bash
uv run pytest tests/test_dictionary_microservice_app.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py -v
```

Expected: PASS with no inline `sys.path.insert(...)` dependency in those test modules.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 4: Add explicit liveness and readiness endpoints

**Files:**

- Modify: `apps/services/dictionary-service/dictionary_service/app_factory.py`
- Modify: `apps/services/dictionary-service/dictionary_service/services/sqlite_backend.py`
- Modify: `apps/services/dictionary-service/dictionary_service/services/query_service.py`
- Modify: `app/services/dictionary/managed_service.py`
- Modify: `apps/desktop/src/main/managedDictionaryService.ts`
- Modify: `deploy/self-host/compose.yml`
- Modify: `tests/test_dictionary_microservice_routes.py`
- Modify: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add route tests that distinguish process liveness from request readiness.

```python
def test_dictionary_microservice_livez_and_readyz_contract(dictionary_microservice_client):
    live = dictionary_microservice_client.get("/livez")
    ready = dictionary_microservice_client.get("/readyz")

    assert live.status_code == 200
    assert ready.status_code == 200
    assert ready.json()["status"] in {"ok", "ready"}
```

Add a controller test that expects readiness probes to use `/readyz`, not `/healthz`.

**Step 2: Run test to verify it fails**

Run:

```bash
uv run pytest tests/test_dictionary_microservice_routes.py::test_dictionary_microservice_livez_and_readyz_contract tests/test_dictionary_query_service_unit.py::test_managed_dictionary_service_reuses_existing_process -v
```

Expected: FAIL because only `/healthz` exists today.

**Step 3: Write minimal implementation**

Implement the following contract:

- `GET /livez`: process is running, no dependency checks
- `GET /readyz`: dictionary backend is loaded enough to serve requests
- `GET /healthz`: temporary compatibility alias to `readyz`

Then switch backend-managed startup, desktop sidecar startup, and Docker healthcheck to use `/readyz` for readiness.

**Step 4: Run test to verify it passes**

Run:

```bash
uv run pytest tests/test_dictionary_microservice_routes.py tests/test_dictionary_query_service_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 5: Add structured service logging around lookup, cache, and parser behavior

**Files:**

- Modify: `apps/services/dictionary-service/dictionary_service/services/query_service.py`
- Modify: `apps/services/dictionary-service/dictionary_service/services/sqlite_backend.py`
- Modify: `app/services/dictionary/remote_query_service.py`
- Modify: `tests/test_dictionary_microservice_query_service.py`
- Modify: `tests/test_dictionary_query_service_unit.py`
- Modify: `apps/services/dictionary-service/README.md`

**Step 1: Write the failing test**

Add focused logging tests using `caplog` to verify at least one stable structured log event is emitted for lookup completion and cache behavior.

```python
@pytest.mark.asyncio
async def test_dictionary_service_logs_lookup_outcome(caplog):
    ...
    assert any("dictionary_lookup_complete" in message for message in caplog.messages)
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_microservice_query_service.py::test_dictionary_service_logs_lookup_outcome -v`

Expected: FAIL because the service currently emits no stable structured lookup log.

**Step 3: Write minimal implementation**

Add logger calls with a small, stable event vocabulary:

- `dictionary_lookup_start`
- `dictionary_cache_hit`
- `dictionary_lookup_complete`
- `dictionary_lookup_error`

Each log line should include enough fields to diagnose behavior:

- `source`
- `word`
- `include_raw_html`
- `cache_hit`
- `found`
- `latency_ms`

Keep this to normal Python logging; do not add a full metrics stack in this phase.

**Step 4: Run test to verify it passes**

Run:

```bash
uv run pytest tests/test_dictionary_microservice_query_service.py tests/test_dictionary_query_service_unit.py -v
```

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 6: Add remote contract tests between backend client and service payloads

**Files:**

- Create: `tests/test_dictionary_service_contract.py`
- Modify: `app/services/dictionary/remote_query_service.py`
- Modify: `apps/services/dictionary-service/dictionary_service/api/routers/dictionary.py`
- Modify: `apps/services/dictionary-service/README.md`

**Step 1: Write the failing test**

Create contract tests that exercise the backend remote client against the exact route/param/header semantics of the service.

```python
@pytest.mark.asyncio
async def test_remote_client_contract_forwards_api_key_and_raw_html(httpx_mock):
    ...
    assert requested_path == "/api/dictionary/collins/mucus"
    assert requested_query == {"include_raw_html": "true"}
    assert requested_headers["X-Dictionary-Service-Key"] == "secret"
```

Add a failure-path case for timeout or 5xx so callers get a controlled lookup failure instead of an unstructured crash.

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_service_contract.py -v`

Expected: FAIL because there is no dedicated contract suite yet and current failure semantics are not locked down.

**Step 3: Write minimal implementation**

Keep the existing public client methods, but make the contract explicit and tested:

- route path
- query param encoding
- API key header behavior
- schema validation
- failure translation policy

If failure translation is changed, keep it minimal and caller-compatible.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_service_contract.py -v`

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 7: Document the stable operational contract

**Files:**

- Modify: `apps/services/dictionary-service/README.md`
- Modify: `docs/playbooks/self-host-release.md`
- Modify: `docs/playbooks/desktop-runtime-release.md`
- Modify: `AGENTS.md`

**Step 1: Write the documentation changes**

Document the post-optimization rules:

- shared package import path is `lumoralingo_dictionary`
- `dictionary-service` route contract and auth header
- `livez` vs `readyz` semantics
- dev startup expectations
- desktop sidecar readiness behavior
- production compose expectations

**Step 2: Verify documentation references the real commands and paths**

Manually verify the docs mention these exact locations:

- `packages/python/lumoralingo_dictionary/pyproject.toml`
- `apps/services/dictionary-service/`
- `scripts/desktop_sidecar_dictionary.py`
- `deploy/self-host/compose.yml`

**Step 3: Commit**

Do not commit unless explicitly requested by the user.

### Task 8: Run focused regression suites for the optimized architecture

**Files:**

- Test: `tests/test_dictionary_shared_package_install.py`
- Test: `tests/test_dictionary_query_service_unit.py`
- Test: `tests/test_dictionary_microservice_app.py`
- Test: `tests/test_dictionary_microservice_query_service.py`
- Test: `tests/test_dictionary_microservice_routes.py`
- Test: `tests/test_dictionary_service_contract.py`
- Test: `tests/test_app_factory_unit.py`

**Step 1: Run the Python regression suite**

Run:

```bash
uv run pytest tests/test_dictionary_shared_package_install.py tests/test_dictionary_query_service_unit.py tests/test_dictionary_microservice_app.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py tests/test_dictionary_service_contract.py tests/test_app_factory_unit.py -v
```

Expected: PASS.

**Step 2: Run desktop verification**

Run:

```bash
pnpm --filter @lumoralingo/desktop typecheck
pnpm --filter @lumoralingo/desktop build:sidecar:backend
pnpm --filter @lumoralingo/desktop test:smoke
```

Expected: PASS.

**Step 3: Run deployment config verification**

Run from `deploy/`:

```bash
uv run pytest tests/test_self_host_release_bundle.py -q
```

Expected: rendered config uses dictionary readiness endpoints and preserves the sibling-service topology.

**Step 4: Record residual risks**

If anything remains intentionally deferred, record only the real residuals, for example:

- no external metrics exporter yet
- no cross-process distributed cache
- no dedicated standalone image build target yet

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

## Execution Order

Implement tasks in this order:

1. Task 1: package formalization
2. Task 2: canonical imports
3. Task 3: bootstrap cleanup
4. Task 4: readiness contract
5. Task 5: observability
6. Task 6: contract tests
7. Task 7: docs
8. Task 8: verification

This order minimizes churn: package/import cleanup comes first, runtime semantics second, and verification/docs last.
