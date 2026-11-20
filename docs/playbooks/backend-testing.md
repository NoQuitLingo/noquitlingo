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
uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -n auto --maxprocesses=4 --dist=loadfile

# Backend fast integration layer only
uv run pytest tests/integration -m integration -v

# Portable pool-size-one lifecycle regression
uv run pytest tests/test_database_connection_lifecycle.py tests/integration/test_connection_lifecycle_api.py -v

# Optional PostgreSQL lifecycle rehearsal; target must be loopback/CI and a test/rehearsal database
$env:LUMORA_TEST_POSTGRES_URL = "postgresql+asyncpg://.../lumora_test_rehearsal"
uv run pytest tests/integration/test_connection_lifecycle_postgres.py -m integration -v

# Portable database seams exercised on real PostgreSQL (owned temporary schema):
# JSONB/UUID/enum/UTC round trips, independent row locks/SKIP LOCKED,
# and durable AUI input plus LISTEN/NOTIFY across connections.
uv run pytest tests/integration/test_database_capabilities_postgres.py -m integration -v

# Audiobook conditional writes, learning mutations, and immutable transcripts on PostgreSQL
uv run pytest tests/integration/test_audiobook_progress_postgres.py tests/integration/test_audiobook_study_basket_postgres.py tests/test_audiobook_transcript_publications.py -m integration -v

# External provider checks only when explicitly intended
uv run pytest -m external -v

# Manual verification checks only when explicitly intended
uv run pytest -m manual -v

# Isolated real FastAPI + Chromium managed content, avatar and review-audio workflows
# Requires installed Web dependencies, Playwright Chromium and FFmpeg.
uv run pytest tests/e2e/test_managed_audiobook_browser.py -q
```

The historically named managed-audiobook process module owns a fresh SQLite
database, content root, synthetic EPUB/Comic/audio fixtures, accounts and
backend/Vite ports for each workflow. It uses real login, upload, publication,
readers and library-removal confirmations, including cancel-without-mutation,
automatic shelf withdrawal and explicit same-content reimport. Audiobook also
covers playback, transcript readiness without restarting current audio and
Intensive Listening. External ASR is controlled; the generated-image node also
controls the image-provider boundary and completion methods on the shared LLM
singleton. API/SSE responses, native image validation, byte storage and browser
media methods are not mocked. Reading uses public
progress APIs to seed its retention assertion; Comic uses actual page navigation
and waits for its matching server sync acknowledgment before removal. Other-account
access and conditional/HEAD denial are exercised for Comic/Audiobook.
Avatar covers actual picker uploads, protected Blob presentation and account
retirement. Podcast review audio starts with an account-scoped offline fixture,
then uses real evidence/plan confirmation, browser cutting/upload, native
validation, private Range playback and first-answer scheduling retained across
reload. It asserts byte-identical canonical M4A preservation. The offline fixture
is admitted through the production scope owner; this does not test download UI.
Await the answer-triggered inventory response before reloading so a response from
the old document cannot satisfy the new page's readiness check.
Generated images use real Books upload, the book gateway's chapter selection,
word lookup/SSE and visualization action. The journey checks exact protected PNG
bytes, decoded Blob presentation and revocation on close, cache reuse across
active accounts without library membership, and anonymous/revoked-session denial
after hot reads. Provider controls are enabled only for that node.
This is not PostgreSQL migration, real-provider, Electron or native playback
qualification. Never point this fixture at shared content or a personal account.

## Console Output

The repository default is intentionally concise: compact progress, short failure
tracebacks, and no expanded warnings summary. The final result still reports the
warning count, and failures keep their assertion messages and failure/error
summary.

Use a one-off `addopts` override when investigating skipped tests or warnings.
These diagnostic commands intentionally run serially so their output stays ordered:

```powershell
# Full test names, skip reasons, warning bodies, and standard tracebacks
uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -o "addopts=-v -ra"

# Compact progress while retaining expanded warning bodies
uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -o "addopts=-q --tb=short"
```

## Marker Policy

`pytest.ini` owns marker registration:

```ini
markers =
    integration: in-process backend integration tests (storage-specific opt-in tiers may also apply)
    postgres: opt-in PostgreSQL concurrency/migration tests requiring LUMORA_TEST_POSTGRES_URL
    external: tests that call real external services or require external credentials
    manual: manual/live-server verification tests excluded from the default gate
```

New `tests/integration/` files should include:

```python
pytestmark = pytest.mark.integration
```

Use module-level markers for files that primarily belong to one layer. If a file mixes local utility checks with provider checks, prefer marking the whole provider-focused file `external` first, then split it later if those local checks need default-gate coverage.

## Default Gate Expectations

The backend default gate must be stable, fast, and external-service-free. It should not require API keys, a running web server, a browser, or external network access. When the marker expression excludes `external`, root test setup clears inherited LLM provider credentials before importing the app so a developer's local `.env` cannot initialize real provider clients during collection.

The root `scripts/test.ps1` command runs `pnpm test:ci` first, then uses `pytest-xdist` with the machine's physical core count capped at four. `loadfile` keeps every test module on one worker, preserving module-local ordering and reducing shared-state risk. Focused pytest commands remain serial unless they opt into `-n` explicitly.

```powershell
uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -n auto --maxprocesses=4 --dist=loadfile
```

Hosted [Backend Tests](../../.github/workflows/backend-tests.yml) runs the lean
selection (`uv run --no-sync python scripts/test-backend-pr.py --durations=12`)
on every PR. Pushes to `main` (including merges) and `dev` run the unchanged
full default command above. Both branches of the workflow use Python 3.13,
locked backend dependencies, FFmpeg, and locked root Node dependencies for
schema freshness. Neither provisions PostgreSQL, provider credentials, or a
browser/device environment.

## Reusable Fixture Ownership

Reusable managed SQL/storage setup lives in `tests/helpers/library_runtime.py`
and `tests/helpers/content_publications.py`, not in executable test modules.
Import only the fixtures/helpers needed by each owner; preserve independent
schema names, production SQLite pragmas, ManagedFiles lifetime and cleanup.

The legacy `tests/e2e/conftest.py` shared frontend/backend process stack is
retired. Modern E2E modules own their ports, content roots, databases and process
cleanup directly; they no longer need a dummy `base_url` to evade legacy startup.
Sanitized browser log transport is covered by Web's `critical-auth.spec.ts`.
Manual provider/dictionary diagnostics live under `scripts/diagnostics/`; their
exit status requires meaningful checks, and they are not default pytest gates.

## SQLite Vs Postgres Limitation

The shared rollback fixture installs `app/db/pragmas.py` so journal-version,
foreign-key, durability and explicit transaction policy cannot drift from the
application. Its externally owned test transaction explicitly uses DEFERRED
begin: it must not reserve the single writer before a router's independently
owned short-session phase runs. This fixture is not proof of the production
single-connection/IMMEDIATE strategy; `test_sqlite_transactions_unit.py` exercises
that strategy with real competing connections/coroutines and rollback/reopen.
Do not issue another manual `BEGIN` after the installed SQLAlchemy begin event.

The default backend pytest setup forces SQLite in `tests/conftest.py` before importing the app. Each pytest process receives a process-specific database in the system temp directory so xdist workers cannot drop or mutate another worker's schema:

```python
TEST_DATABASE_PATH = Path(gettempdir()) / f"lumoralingo-pytest-{os.getpid()}.db"
TEST_DATABASE_URL = f"sqlite+aiosqlite:///{TEST_DATABASE_PATH.as_posix()}"
os.environ["DATABASE_URL"] = TEST_DATABASE_URL
```

`pytest.ini` still declares a Postgres URL for environment defaults, but the default pytest fixture path is SQLite. Treat the fast integration layer as API/DI/persistence smoke coverage, not as proof of PostgreSQL-specific behavior.

Do not use this layer as the only coverage for JSONB, TIMESTAMPTZ semantics, indexes, dialect-specific upserts, or PostgreSQL-only SQL. PostgreSQL owners select only `LUMORA_TEST_POSTGRES_URL` through
`tests/helpers/postgres.py`, and carry the `postgres` marker (mixed fixtures mark
only their PostgreSQL parameter). An absent URL is an explicit skip; invalid or
unsafe configured targets remain failures. The required selection mode fails
rather than silently skipping. Owners retain their host/database safety checks,
independent temporary schemas, pool sizes and cleanup; no default application
DB URL is a fallback, and SQLite is not a replacement for this tier.

```powershell
$env:LUMORA_TEST_POSTGRES_URL = "postgresql+asyncpg://.../lumora_test_rehearsal"
uv run pytest tests -m postgres -v
```

Audiobook progress and chapter-learning mutations use PostgreSQL-specific
serialization in production. Their opt-in tests use the same loopback/rehearsal
safety contract and must prove concurrent conditional writes, idempotent replay,
rewinds, tombstone suppression, and explicit revival. Transcript-publication tests
also exercise duplicate publication races, lease fencing, immutable regeneration,
and URL/file ASR cleanup against PostgreSQL. They do not claim independently fetched
audio is byte-identical. SQLite coverage cannot replace this evidence.

## Session Isolation Caveat

Most fast integration tests should use the shared `client` or integration-specific `db_only_client` fixtures so request handling uses the transaction-scoped `db_session`.

Be careful with services that open independent sessions. Inject `get_async_session_factory` in `tests/integration/conftest.py` so authentication and read/generate/write services remain inside the test transaction. Do not import `AsyncSessionLocal` directly into feature code.

## Deferred Targets

- Content progress write/read/idempotency belongs in a future Postgres integration layer or after the service has a dialect-safe test path.
- Unfamiliar/proficiency aggregation should wait until tests can safely provide a real current user and avoid or explicitly manage independent `AsyncSessionLocal()` writes.
