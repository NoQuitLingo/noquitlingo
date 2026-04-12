# Dictionary Service Runtime Integration Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** First extract dictionary-domain code into a shared Python package, then integrate the standalone dictionary service into development, desktop, and production runtime flows so the main backend consistently uses remote dictionary queries with minimal user configuration.

**Architecture:** Split the work into two layers. Layer 1 extracts dictionary schemas, parsers, and HTML-processing helpers into a shared Python package consumed by both the main backend and the standalone dictionary service. Layer 2 keeps one runtime model everywhere: the main backend talks to the dictionary service over HTTP, development auto-manages the dictionary service from the backend process, desktop auto-manages a second sidecar from Electron, and production runs the dictionary service as an explicit sibling container in Docker Compose.

**Tech Stack:** FastAPI, asyncio subprocess management, httpx, Electron main-process Node child processes, Docker Compose, pytest

---

### Task 1: Extract shared dictionary package

**Files:**

- Create: `packages/python/lumoralingo_dictionary/__init__.py`
- Create: `packages/python/lumoralingo_dictionary/schemas/collins.py`
- Create: `packages/python/lumoralingo_dictionary/schemas/ldoce.py`
- Create: `packages/python/lumoralingo_dictionary/parsers/collins.py`
- Create: `packages/python/lumoralingo_dictionary/parsers/ldoce.py`
- Create: `packages/python/lumoralingo_dictionary/html.py`
- Modify: `app/models/dictionary/collins_schemas.py`
- Modify: `app/models/dictionary/ldoce_schemas.py`
- Modify: `app/services/dictionary/collins_parser.py`
- Modify: `app/services/dictionary/ldoce_parser.py`
- Modify: `app/services/dictionary/sqlite_backend.py`
- Modify: `apps/services/dictionary-service/dictionary_service/services/query_service.py`
- Modify: `apps/services/dictionary-service/dictionary_service/services/sqlite_backend.py`
- Test: `tests/test_dictionary_query_service_unit.py`
- Test: `tests/test_dictionary_microservice_query_service.py`

**Step 1: Write the failing test**

Add tests that prove:

- shared parsers/schemas can be imported directly from `packages.python.lumoralingo_dictionary`
- app-level parser/schema modules re-export the shared implementations
- microservice code can use the shared package without importing parser/schema code from `app.*`

**Step 2: Run test to verify it fails**

Run the narrowest new pytest target for the shared package.
Expected: FAIL because the shared package does not exist yet.

**Step 3: Write minimal implementation**

Extract only dictionary-domain code that is safe to share:

- Collins/LDOCE schemas
- Collins/LDOCE parsers
- HTML definition decode and rewrite helpers used by sqlite backends

Keep business workflows in the main backend. Use thin app-level compatibility wrappers where helpful so the rest of the codebase does not need a mass import rewrite.

**Step 4: Run test to verify it passes**

Run the same narrow pytest target.
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 2: Lock in backend-managed dictionary service config defaults

**Files:**

- Modify: `app/config.py`
- Test: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add a config-focused test that proves the runtime defaults match the new low-config design.

```python
def test_dictionary_runtime_defaults_support_managed_remote_mode():
    from app.config import Settings

    settings = Settings()
    assert settings.DICTIONARY_QUERY_MODE == "remote"
    assert settings.DICTIONARY_SERVICE_MANAGED is True
    assert settings.DICTIONARY_SERVICE_BASE_URL
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_dictionary_runtime_defaults_support_managed_remote_mode -v`
Expected: FAIL because the new config defaults/field do not exist yet.

**Step 3: Write minimal implementation**

In `app/config.py`:

- change `DICTIONARY_QUERY_MODE` default from `local` to `remote`
- add `DICTIONARY_SERVICE_MANAGED: bool = True`
- give `DICTIONARY_SERVICE_BASE_URL` a usable local default such as `http://127.0.0.1:8011`
- keep existing remote client contract unchanged for callers

Do not add extra config until a concrete caller needs it.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_dictionary_runtime_defaults_support_managed_remote_mode -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 2: Add backend dev-time managed dictionary service controller

**Files:**

- Create: `app/services/dictionary/managed_service.py`
- Modify: `app/app_factory.py`
- Test: `tests/test_app_factory_unit.py`

**Step 1: Write the failing test**

Add a unit test that proves the backend lifespan starts and stops a managed dictionary service only when needed.

```python
@pytest.mark.asyncio
async def test_lifespan_starts_and_stops_managed_dictionary_service(monkeypatch):
    calls = []

    class _Controller:
        async def start_if_needed(self):
            calls.append("start_if_needed")

        async def stop(self):
            calls.append("stop")

    monkeypatch.setattr(app_factory, "create_managed_dictionary_service_controller", lambda: _Controller())
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_QUERY_MODE", "remote")
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_SERVICE_MANAGED", True)

    async with app_factory.lifespan(FastAPI()):
        pass

    assert calls == ["start_if_needed", "stop"]
```

Also add a negative-path test where `DICTIONARY_SERVICE_MANAGED=False` or `DICTIONARY_QUERY_MODE=local` and no controller starts.

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_app_factory_unit.py::test_lifespan_starts_and_stops_managed_dictionary_service -v`
Expected: FAIL because no managed dictionary controller exists yet.

**Step 3: Write minimal implementation**

Create `app/services/dictionary/managed_service.py` with a small controller that:

- checks whether dictionary service management is enabled
- probes `DICTIONARY_SERVICE_BASE_URL/healthz`
- starts `uv run uvicorn dictionary_service.main:app --app-dir apps/services/dictionary-service --host 127.0.0.1 --port 8011` only when probe fails
- remembers whether this backend instance launched the process
- stops only the process it launched

Integrate it into `app/app_factory.py` lifespan startup/shutdown.

Keep this controller development-focused. Do not make production process supervision implicit inside the backend.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_app_factory_unit.py::test_lifespan_starts_and_stops_managed_dictionary_service -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 3: Cover dictionary managed-service probe and subprocess behavior

**Files:**

- Modify: `app/services/dictionary/managed_service.py`
- Test: `tests/test_dictionary_query_service_unit.py`

**Step 1: Write the failing test**

Add focused controller tests for:

- reusing an already-running dictionary service (no spawn)
- spawning when health probe fails
- forwarding configured API host/port/base URL assumptions correctly
- not stopping external processes it did not launch

```python
@pytest.mark.asyncio
async def test_managed_dictionary_service_reuses_existing_process(monkeypatch):
    spawned = []
    controller = ManagedDictionaryServiceController(...)
    monkeypatch.setattr(controller, "_probe_ready", AsyncMock(return_value=True))
    monkeypatch.setattr(controller, "_spawn_process", lambda: spawned.append("spawn"))

    await controller.start_if_needed()

    assert spawned == []
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_managed_dictionary_service_reuses_existing_process -v`
Expected: FAIL because the controller behavior is incomplete.

**Step 3: Write minimal implementation**

Implement the smallest controller API needed for the tests:

- `start_if_needed()`
- `stop()`
- internal readiness probe helper
- internal spawn helper

Use dependency injection or monkeypatchable helpers so tests do not spawn real processes.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_query_service_unit.py::test_managed_dictionary_service_reuses_existing_process -v`
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 4: Add desktop dictionary sidecar controller contract

**Files:**

- Create: `apps/desktop/src/main/managedDictionaryService.ts`
- Test: `apps/desktop/src/main/managedDictionaryService.test.ts` or nearest existing desktop unit test location if the repo already has a preferred pattern
- Modify: `apps/desktop/src/main/index.ts`

**Step 1: Write the failing test**

Add a desktop-side unit test that proves Electron can manage a second sidecar process using the same pattern as `managedBackend.ts`.

Example behaviors to test:

- resolve sidecar launcher command
- probe `/healthz`
- start if missing
- stop on app shutdown

If the desktop package has no current unit-test harness for main-process files, add a minimal deterministic test file next to existing patterns or document an equivalent smoke-test-first approach before implementation.

**Step 2: Run test to verify it fails**

Run the narrowest desktop test command available for the new file.
Expected: FAIL because the controller does not exist yet.

**Step 3: Write minimal implementation**

Create `managedDictionaryService.ts` modeled after `managedBackend.ts` with dictionary-specific behavior:

- health URL default `http://127.0.0.1:8011/healthz`
- launcher env/command resolution for packaged and dev modes
- child-process logging
- readiness wait loop
- safe stop behavior on Windows and non-Windows

In `index.ts`, initialize dictionary sidecar before the main backend sidecar so the backend can rely on remote dictionary startup.

**Step 4: Run test to verify it passes**

Run the same narrow desktop test command.
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 5: Wire desktop backend env to consume the managed dictionary service

**Files:**

- Modify: `apps/desktop/src/main/managedBackend.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `scripts/desktop_sidecar_backend.py`
- Test: desktop smoke test or targeted unit test

**Step 1: Write the failing test**

Add a test or smoke assertion that proves the managed backend receives remote dictionary env values when desktop starts both sidecars.

Desired checks:

- backend env contains `DICTIONARY_QUERY_MODE=remote`
- backend env contains `DICTIONARY_SERVICE_BASE_URL=http://127.0.0.1:<dict-port>`
- backend no longer requires manual dictionary startup in desktop mode

**Step 2: Run test to verify it fails**

Run the narrowest desktop verification command for this behavior.
Expected: FAIL because dictionary env is not injected yet.

**Step 3: Write minimal implementation**

Update desktop runtime wiring so:

- dictionary controller starts first
- backend controller receives dictionary base URL and remote mode env
- `desktop_sidecar_backend.py` respects env-only runtime config and does not need dictionary-specific code

Keep changes minimal and follow the existing desktop sidecar env injection pattern.

**Step 4: Run test to verify it passes**

Run the same narrow desktop verification command.
Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 6: Add production dictionary-service container to Docker Compose

**Files:**

- Modify: `deploy/docker-compose.yml`
- Modify: `deploy/scripts/deploy.sh` only if runtime env/docs assumptions need adjustment
- Test: config/import smoke check if introduced; otherwise verification via compose config

**Step 1: Write the failing test**

If there is no automated compose test harness, add a shell-level verification target first or plan to use `docker compose config` as the failing verification step.

Minimum expected production behavior:

- new `dictionary-service` container exists
- `app` depends on it or is configured to address it by service name
- dictionary container mounts `../resources:/app/resources:ro`
- app env includes `DICTIONARY_QUERY_MODE=remote`
- app env includes `DICTIONARY_SERVICE_BASE_URL=http://dictionary-service:8011`

**Step 2: Run verification to show current config is missing this behavior**

Run from `deploy/`:

```bash
docker compose --env-file .env config
```

Expected: current output has no `dictionary-service` and no dictionary remote env wiring.

**Step 3: Write minimal implementation**

Update `deploy/docker-compose.yml` to add the dictionary service container.

Recommended shape:

- same app image as the main backend container for now, to avoid separate image complexity
- command runs `uvicorn dictionary_service.main:app --app-dir apps/services/dictionary-service --host 0.0.0.0 --port 8011`
- mount `../resources:/app/resources:ro`
- healthcheck probes `http://localhost:8011/healthz`
- `app` env points at `http://dictionary-service:8011`

Do not expose dictionary-service through nginx.

**Step 4: Run verification to prove the compose model is correct**

Run:

```bash
docker compose --env-file .env config
```

Expected: rendered config includes both services and the remote dictionary env wiring.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 7: Update local/dev and production runtime documentation

**Files:**

- Modify: `apps/services/dictionary-service/README.md`
- Modify: `docs/playbooks/desktop-runtime-release.md`
- Modify: `docs/playbooks/deployment-script-operations.md`
- Modify: `AGENTS.md`

**Step 1: Write the failing test if any code/config behavior is introduced**

No automated test required for doc-only updates.

**Step 2: Write minimal documentation updates**

Document:

- backend-managed dev startup behavior
- desktop dual-sidecar behavior and required launcher artifacts
- production compose topology and env expectations
- operational distinction: dev auto-managed vs production explicitly deployed

Keep docs aligned with the final chosen architecture and exact paths.

**Step 3: Optional smoke verification**

If you add runnable command examples, manually compare them against the actual implementation paths and env variable names.

**Step 4: Commit**

Do not commit unless explicitly requested by the user.

### Task 8: Run focused backend and microservice verification

**Files:**

- Test: `tests/test_dictionary_query_service_unit.py`
- Test: `tests/test_app_factory_unit.py`
- Test: `tests/test_dictionary_microservice_app.py`
- Test: `tests/test_dictionary_microservice_query_service.py`
- Test: `tests/test_dictionary_microservice_routes.py`

**Step 1: Run focused verification**

Run:

```bash
uv run pytest tests/test_dictionary_query_service_unit.py tests/test_app_factory_unit.py tests/test_dictionary_microservice_app.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py -v
```

Expected: PASS.

**Step 2: Fix minimal failures only**

If failures occur, fix only the smallest root cause and rerun the same suite.

**Step 3: Commit**

Do not commit unless explicitly requested by the user.

### Task 9: Run desktop verification for dual-sidecar startup

**Files:**

- Test: desktop smoke/e2e command(s)

**Step 1: Run the narrowest desktop verification that proves startup order and readiness**

Prefer an existing desktop smoke path if possible, such as:

```bash
pnpm --filter @lumoralingo/desktop test:smoke
```

If a smaller targeted command exists by the time of implementation, use that instead.

Expected: PASS, with desktop able to start backend runtime while dictionary sidecar is available first.

**Step 2: Fix minimal failures only**

If desktop startup fails, adjust only the direct cause and rerun the same verification.

**Step 3: Commit**

Do not commit unless explicitly requested by the user.

### Task 10: Run production-ready regression and record residual risks

**Files:**

- Test: `docker compose --env-file deploy/.env config` from `deploy/`
- Test: `uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_router_unit.py tests/test_dictionary_service_unit.py tests/test_dictionary.py tests/test_inspect_router.py tests/test_content_feeder.py tests/test_context_service.py tests/test_agent_functions_activity_query_unit.py tests/test_aui_incremental_vocab.py tests/test_app_factory_unit.py tests/test_dictionary_microservice_app.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py -v`

**Step 1: Run compose rendering verification**

Run from `deploy/`:

```bash
docker compose --env-file .env config
```

Expected: PASS.

**Step 2: Run comprehensive Python regression**

Run:

```bash
uv run pytest tests/test_dictionary_query_service_unit.py tests/test_dictionary_router_unit.py tests/test_dictionary_service_unit.py tests/test_dictionary.py tests/test_inspect_router.py tests/test_content_feeder.py tests/test_context_service.py tests/test_agent_functions_activity_query_unit.py tests/test_aui_incremental_vocab.py tests/test_app_factory_unit.py tests/test_dictionary_microservice_app.py tests/test_dictionary_microservice_query_service.py tests/test_dictionary_microservice_routes.py -v
```

Expected: PASS.

**Step 3: Record verification evidence and residual deployment risks**

Explicitly note any remaining risks that are deployment-only rather than code-level, for example:

- dictionary service still imports shared modules from the main repo tree
- desktop sidecar packaging may still need a dedicated second build artifact
- production image may eventually need a dedicated dictionary-service package or shared Python package extraction

**Step 4: Commit**

Do not commit unless explicitly requested by the user.
