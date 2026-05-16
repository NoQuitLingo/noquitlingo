# Backend Fast Integration Tests Design

Status: approved design, revised after full-context review.

## Goal

Build a clear, stable backend fast integration-test layer that runs in-process against the FastAPI app without external services, and make it obvious which tests are unit, fast integration, Postgres-specific, external-service, or manual checks.

## Current Context

Backend tests currently live mostly under `tests/` with mixed naming. Many `*_router_unit.py` files call router functions directly, while some API tests use the shared `client` fixture from `tests/conftest.py` and exercise FastAPI through `httpx.AsyncClient` plus `ASGITransport`. There are true external-service checks such as `tests/test_voice_lab_integration.py`, `tests/test_deepgram_websocket.py`, and `tests/test_elevenlabs_websocket.py`. There are also manual or legacy checks under `tests/verification/` and process-level e2e tests under `tests/e2e/`.

The default backend test fixture currently forces `DATABASE_URL` to SQLite (`sqlite+aiosqlite:///./test.db`) before importing the app, even though `pytest.ini` declares a Postgres URL. This makes the default backend test path portable and fast, but it means the default gate is not a Postgres integration gate. Any behavior that depends on PostgreSQL-specific SQL, JSONB, TIMESTAMPTZ semantics, indexes, or dialect-specific upserts should not be treated as covered by the SQLite fast integration layer.

## Scope

This pass creates a first-class fast integration layer and makes the default backend command external-service-free:

- Add `tests/integration/` for stable in-process API flows.
- Add explicit pytest markers for `integration`, `external`, and `manual`.
- Update the default backend test command to exclude external and manual tests.
- Add or migrate focused API flow tests that cover router wiring, dependency injection, validation, auth behavior where practical, service orchestration, and SQLite-backed persistence.
- Document the commands and ownership so future tests land in the right layer.

## Non-Goals

- Do not chase coverage percentages.
- Do not rewrite all existing `*_unit.py` router tests in this pass.
- Do not add real LLM, Deepgram, ElevenLabs, Google, RSS network calls, or large dictionary/resource scans to the default gate.
- Do not introduce a required Postgres CI dependency in this pass.
- Do not add content progress write integration coverage to the SQLite fast layer; its service currently uses PostgreSQL-specific upsert paths.
- Do not add unfamiliar/proficiency end-to-end aggregation coverage until the current-user fixture and `AsyncSessionLocal()` isolation issues are addressed.
- Do not fix unrelated production bugs unless a new integration test exposes a real regression that blocks the gate.

## Layer Model

Backend tests should be classified by runtime boundary:

- Unit tests: direct pure-function, service, helper, or router-function tests with local fakes and mocks. Keep these under existing `tests/test_*_unit.py` style unless a domain already uses a different file name.
- Fast integration tests: `tests/integration/test_*.py`, marked `integration`, using ASGI in-process requests and SQLite-backed persistence. These must not call external services.
- Postgres integration tests: future `tests/integration_postgres/` or `postgres` marker, for JSONB, TIMESTAMPTZ, indexes, dialect-specific upserts, and database-specific behavior. Not part of this first pass.
- External integration tests: marked `external`, for real provider calls or credit-consuming network checks. They must be opt-in and must not run in the default backend gate.
- Manual verification tests: marked `manual`, for ad hoc live-server probes or verification scripts that should not run in the default backend gate.
- E2E/process tests: `tests/e2e/`, for separate backend/frontend processes or browser/runtime scenarios. Keep excluded from the default backend gate.

## Fixture Strategy

Start minimal. Reuse the existing `tests/conftest.py` app, database, `db_session`, and `client` fixtures for most first-pass fast integration tests so this pass does not destabilize the whole suite.

Add `tests/integration/conftest.py` only for integration-specific helpers that are needed by multiple new tests. The first required helper is a `db_only_client` fixture for auth integration tests: it should override `get_db` but must not override auth dependencies, so register/login/token validation are exercised as real API behavior.

The existing `client` fixture overrides both `get_db` and `get_current_user_id`. That is useful for many authenticated API integration tests such as review APIs, but it is not suitable for testing real auth token behavior.

Avoid fast integration tests for routes whose services open independent `AsyncSessionLocal()` sessions unless the test deliberately accounts for the isolation risk. Existing code with independent session factories can bypass the transaction-scoped `db_session`, causing visibility and cleanup issues under SQLite.

## First Coverage Targets

The first batch should focus on high-value flows with low fixture cost:

- Books API classification: move or mark the existing `tests/test_books_api.py` ASGI+DB test as `integration` instead of adding a duplicate.
- Auth smoke: registration status, register, login, and current-user profile through a `db_only_client` that does not override auth dependencies.
- Review smoke: create a review item, query review state, complete it, and verify a durable state transition through public API calls.

Deferred targets:

- Content progress write/read/idempotency belongs in a future Postgres integration layer or after the service has a dialect-safe test path. `content_progress_service` currently uses PostgreSQL-specific `insert(...).on_conflict_do_update(...).returning(...)`.
- Unfamiliar/proficiency aggregation should wait until tests can safely provide a real `current_user` and avoid or explicitly manage the proficiency service's independent `AsyncSessionLocal()` writes.
- Content/catalog or player assembly smoke can be added later if it can use stable, minimal fakes without real filesystem-heavy discovery.

Each test should protect an externally visible API contract: status code, response shape, persisted state, and important invariants. Prefer fewer tests that cross real boundaries over many shallow assertions.

## Command Model

Recommended commands:

```powershell
# Backend default fast gate, excluding process-level e2e, external providers, and manual verification
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"

# Backend fast integration layer only
uv run pytest tests/integration -m integration -v

# External provider checks only when explicitly intended
uv run pytest -m external -v

# Manual verification checks only when explicitly intended
uv run pytest -m manual -v
```

`scripts/test.ps1` should use the updated default backend command. Existing GitHub workflows do not currently run the full backend pytest gate; if backend fast integration should be CI-enforced, add a separate backend workflow or backend job in a later pass.

## Marker Policy

Add marker definitions to `pytest.ini`:

```ini
markers =
    integration: fast in-process backend integration tests with no external services
    external: tests that call real external services or require external credentials
    manual: manual/live-server verification tests excluded from the default gate
```

New files under `tests/integration/` should include `pytestmark = pytest.mark.integration` at module level.

External-service tests should use `pytestmark = pytest.mark.external` or mark individual tests, and should skip unless credentials and explicit configuration are present. Manual verification tests that are pytest-discoverable should use `pytestmark = pytest.mark.manual`.

Future markers such as `postgres`, `api`, or `db` can be added once the first fast integration layer is stable. Avoid over-classifying existing tests in this pass.

## Success Criteria

This pass is successful when:

- `tests/integration/` exists and contains focused API flow tests or migrated ASGI+DB tests.
- `pytest.ini` defines `integration`, `external`, and `manual` markers.
- `scripts/test.ps1` excludes `external` and `manual` tests from the backend default gate.
- Fast integration tests run with `uv run pytest tests/integration -m integration -v`.
- The backend default gate runs with `uv run pytest tests --ignore=tests/e2e -m "not external and not manual"` and does not require external credentials.
- Documentation explains where to add new backend integration tests and calls out the SQLite-vs-Postgres limitation.
- Deferred flows are documented rather than hidden behind broad mocks or unstable fixture behavior.
