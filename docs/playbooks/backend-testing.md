# Backend Testing Playbook

This playbook defines where backend pytest tests belong and which commands should run by default.

## Test Layers

- Unit tests: direct pure-function, service, helper, or router-function tests with local fakes and mocks. Keep the existing `tests/test_*_unit.py` naming when it matches the domain.
- Fast integration tests: `tests/integration/test_*.py`, marked `integration`, using in-process FastAPI requests through ASGI plus SQLite-backed persistence. These tests must not call external services.
- Postgres integration tests: opt-in coverage for JSONB, TIMESTAMPTZ, indexes, dialect-specific races, transaction state, and PostgreSQL-only behavior. This is not part of the default gate.
- External integration tests: marked `external`, for real provider calls or credential/credit-consuming network checks.
- Manual verification tests: marked `manual`, for live-server probes and ad hoc verification scripts.
- E2E/process tests: `tests/e2e/`, for separate backend/frontend processes or browser/runtime scenarios.

## Where To Add Tests

- Add stable API flow coverage to `tests/integration/` and set `pytestmark = pytest.mark.integration` at module level.
- Keep pure logic and direct service tests in the existing root `tests/test_*.py` structure.
- Mark real provider tests with `pytestmark = pytest.mark.external`.
- Mark pytest-discoverable manual/live-server checks with `pytestmark = pytest.mark.manual`.
- Do not add provider calls, RSS network calls, real LLM calls, or large resource scans to `tests/integration/`.

## Commands

```powershell
# Root fast gate: JS/Web/Mobile first, then backend fast pytest gate
./scripts/test.ps1

# Backend default fast gate, excluding process-level e2e, external providers, and manual checks
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"

# Backend fast integration layer only
uv run pytest tests/integration -m integration -v

# Portable pool-size-one lifecycle regression
uv run pytest tests/test_database_connection_lifecycle.py tests/integration/test_connection_lifecycle_api.py -v

# Optional PostgreSQL lifecycle rehearsal; target must be loopback/CI and a test/rehearsal database
$env:LUMORA_TEST_POSTGRES_URL = "postgresql+asyncpg://.../lumora_test_rehearsal"
uv run pytest tests/integration/test_connection_lifecycle_postgres.py -m integration -v

# External provider checks only when explicitly intended
uv run pytest -m external -v

# Manual verification checks only when explicitly intended
uv run pytest -m manual -v
```

## Marker Policy

`pytest.ini` owns marker registration:

```ini
markers =
    integration: fast in-process backend integration tests with no external services
    external: tests that call real external services or require external credentials
    manual: manual/live-server verification tests excluded from the default gate
```

New `tests/integration/` files should include:

```python
pytestmark = pytest.mark.integration
```

Use module-level markers for files that primarily belong to one layer. If a file mixes local utility checks with provider checks, prefer marking the whole provider-focused file `external` first, then split it later if those local checks need default-gate coverage.

## Default Gate Expectations

The backend default gate must be stable, fast, and external-service-free. It should not require API keys, a running web server, a browser, or external network access.

The root `scripts/test.ps1` command runs `pnpm test:ci` first, then:

```powershell
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"
```

## SQLite Vs Postgres Limitation

The default backend pytest setup forces SQLite in `tests/conftest.py` before importing the app:

```python
TEST_DATABASE_URL = "sqlite+aiosqlite:///./test.db"
os.environ["DATABASE_URL"] = TEST_DATABASE_URL
```

`pytest.ini` still declares a Postgres URL for environment defaults, but the default pytest fixture path is SQLite. Treat the fast integration layer as API/DI/persistence smoke coverage, not as proof of PostgreSQL-specific behavior.

Do not use this layer as the only coverage for JSONB, TIMESTAMPTZ semantics, indexes, dialect-specific upserts, or PostgreSQL-only SQL. The lifecycle Postgres module accepts only `LUMORA_TEST_POSTGRES_URL`, safety-checks the host/database name, creates an isolated temporary schema, and removes that schema after the run. It must never target production.

## Session Isolation Caveat

Most fast integration tests should use the shared `client` or integration-specific `db_only_client` fixtures so request handling uses the transaction-scoped `db_session`.

Be careful with services that open independent sessions. Inject `get_async_session_factory` in `tests/integration/conftest.py` so authentication and read/generate/write services remain inside the test transaction. Do not import `AsyncSessionLocal` directly into feature code.

## Deferred Targets

- Content progress write/read/idempotency belongs in a future Postgres integration layer or after the service has a dialect-safe test path.
- Unfamiliar/proficiency aggregation should wait until tests can safely provide a real current user and avoid or explicitly manage independent `AsyncSessionLocal()` writes.
- Backend CI enforcement can be added later if the fast backend gate should become PR-enforced rather than local/script-enforced.
