# Isolated Mobile Learning-Mutation E2E Plan

**Date:** 2026-09-04

**Status:** Implemented and locally verified

**Implementation update:** 2026-09-04

**Scope:** Android development client, Maestro, the real FastAPI process, and a run-scoped PostgreSQL database

This record preserves the isolation, public-API verification and process/database
ownership decisions. Its implementation checklist and dated result are historical,
not a live test-status tracker. Current commands and prerequisites belong in the
[Mobile Maestro guide](../../apps/mobile/maestro/README.md); use the
[frontend/mobile testing playbook](../playbooks/frontend-mobile-testing.md) for
gate selection.

## 1. Goal

Add a repeatable end-to-end suite that proves a learning action performed in the Mobile UI is durably persisted by the real Backend.

The first vertical slice will open the deterministic EPUB fixture in Sentence Study, mark the first sentence as **Clear**, observe the UI advance, and then verify the persisted result through the authenticated public API.

This suite is intentionally stronger than the existing Maestro smoke flows:

- existing smoke flows prove that routes and controls render;
- this suite proves that a real Mobile interaction crosses the API boundary, executes the production learning service, writes to PostgreSQL, and is observable through a later API read;
- every run owns and deletes its database and content fixtures, so it never depends on or modifies a developer's normal learning state.

## 2. Decisions

### 2.1 Use a real PostgreSQL engine

The suite will provision a new database for every run. SQLite is not sufficient because learning and content-progress paths use PostgreSQL-specific behavior, and the purpose of this suite is to exercise the same database engine used in production.

A database-per-run boundary is preferred over a schema-per-run boundary because Alembic migrations and application startup then see a normal database layout without relying on `search_path` overrides. It also gives cleanup one explicit ownership unit.

### 2.2 Verify through public interfaces

Direct database access is allowed only for test-environment provisioning:

- create and drop the run-scoped database;
- apply migrations;
- create deterministic prerequisite data;
- pre-populate deterministic collocation-cache misses so the UI does not need an AI provider.

The learning mutation itself must be performed by Mobile, and its result must be verified through Backend API responses. A SQL query is not an acceptable postcondition because it would bypass the public contract that clients actually consume.

### 2.3 Keep provider calls out of the suite

No real LLM, speech, image, OCR, transcription, or other paid/external provider may be contacted.

The isolated Backend environment will:

- blank all known provider credentials inherited from the developer shell or `.env`;
- disable image generation and collocation prefetch;
- point applicable provider base URLs at a loopback fail-closed address as defense in depth;
- pre-seed empty collocation results for every sentence in the fixture;
- fail the setup if deterministic prerequisite state cannot be created.

The selected **Clear** path does not require generated explanation content.

### 2.4 Start with one high-value vertical slice

Version 1 covers one exact state transition instead of several shallow flows. Once the harness is stable, further mutations can reuse it without duplicating lifecycle code.

Initial scenario:

1. Authenticate as the run-scoped `admin@test.com` fixture account.
2. Discover the deterministic EPUB item through `/api/content/catalog/epub`, accepting its scanner-owned file-stem title while keeping the content identity exact.
3. Discover its single Sentence Study-capable unit through `/api/content/units/epub`; the unit exposes the user-facing `Mobile E2E Reading Fixture` title.
4. Assert the Sentence Study progress precondition is empty.
5. Use Maestro to open Sentence Study and press the stable `sentence-study-clear` control.
6. Assert Mobile advances from Sentence 1 to Sentence 2.
7. Poll `GET /api/sentence-study/{source_id}/progress` and require this exact durable state:
   - `source_id` equals the discovered unit source ID;
   - `studied_count == 1`;
   - `clear_count == 1`;
   - `unclear_count == 0`;
   - `current_index == 1`.

## 3. Test Boundary

```text
Android device
  └─ installed Expo development client
      └─ JavaScript bundle from Metro on host :8081
          └─ HTTP through adb reverse, device :8000
              └─ run-owned FastAPI process on a free host port
                  └─ run-owned PostgreSQL database
                  └─ run-owned CONTENT_ROOT and USER_HOME

Test controller
  ├─ provisions and migrates the database
  ├─ seeds deterministic user/content/cache state
  ├─ starts and stops owned processes
  ├─ configures and restores adb reverse mappings
  ├─ invokes Maestro with an isolated Maestro home
  └─ verifies preconditions and postconditions through HTTP APIs
```

The controller may reuse an already-running Metro server. If port 8081 is unavailable because Metro is absent, it may start Metro and must stop only the process it started. The controller always starts its own Backend process because reusing a normal development Backend would break database isolation.

## 4. Lifecycle

The orchestration command will implement the following fail-closed state machine.

### Phase A: Preflight

1. Confirm `adb`, `maestro`, `pnpm`, and the current Python environment are available.
2. Confirm exactly one selected Android device is reachable, or require an explicit serial when multiple devices are connected.
3. Confirm the LumoraLingo development client is installed.
4. Parse the PostgreSQL administrative URL.
5. Reject non-PostgreSQL URLs.
6. Reject non-loopback PostgreSQL hosts unless the caller passes an explicit remote-test opt-in.
7. Generate a database name using the strict prefix `lumoralingo_maestro_e2e_` plus a random run ID.
8. Create an isolated temporary root outside normal application data.

No app process is started before all safety checks pass.

### Phase B: Provision

1. Connect to the PostgreSQL maintenance database, never to a caller-supplied application database as the mutation target.
2. Create the generated run database in autocommit mode.
3. Build a child environment containing:
   - the generated `DATABASE_URL`;
   - run-owned `CONTENT_ROOT`;
   - run-owned `USER_HOME`;
   - a run-specific auth secret;
   - provider credentials cleared;
   - external-generation features disabled.
4. Run `alembic upgrade head` in that environment.
5. Generate the deterministic EPUB, comic, and audiobook fixtures in the isolated content root.
6. Rebuild the persistent content index against the isolated database and content root.
7. Create the deterministic Mobile account used by the existing dev-only login flow.
8. Seed empty collocation-cache entries for all Sentence Study fixture sentences.

Every provisioning subprocess receives the same isolated environment. Importing `app.config` before that environment is installed is forbidden because settings are process-global.

### Phase C: Start runtime

1. Reserve a free loopback host port.
2. Start `uvicorn app.main:app` as an owned child process with the isolated environment.
3. Wait for Backend readiness with a bounded timeout and include only redacted logs on failure.
4. Reuse Metro on host port 8081, or start and wait for an owned Metro process.
5. Configure:
   - `adb reverse tcp:8081 tcp:8081`;
   - `adb reverse tcp:8000 tcp:<isolated-backend-port>`.
6. Record any existing reverse mappings so cleanup can restore rather than silently remove developer state.

### Phase D: Establish API preconditions

1. Log in through `POST /api/auth/login`.
2. Keep the access token only in memory and never print it.
3. Discover the fixture book and unit through content APIs; do not hard-code an implementation-private database ID.
4. Require exactly one matching fixture and one selected Sentence Study-capable unit.
5. Read Sentence Study progress and require an empty state before Maestro runs.

A failed precondition aborts the run instead of attempting to repair state in place.

### Phase E: Execute and verify

1. Run the dedicated Maestro mutation flow with a unique temporary Maestro home to avoid Maestro session-database locking.
2. Use stable native test IDs for the screen position and Clear action; visible English text remains only a semantic assertion after the shared flow pins `en-US`.
3. Require the UI to advance to Sentence 2.
4. Poll the authenticated progress API for a short bounded interval.
5. Compare the response with the exact expected durable state.

### Phase F: Cleanup

Cleanup runs in `finally` regardless of setup, Maestro, assertion, interruption, or Backend failure:

1. terminate only Backend and Metro processes owned by the run;
2. remove or restore only adb reverse mappings modified by the run;
3. terminate sessions connected to the generated database;
4. validate the generated database name again immediately before destructive SQL;
5. drop the generated database;
6. delete the run-owned content, user-home, logs, and Maestro-home directories.

An optional `--keep-on-failure` mode retains redacted local logs, fixture files, and Maestro artifacts for diagnosis, but it still stops the Backend, restores adb mappings, and drops the database. The default is full cleanup of both database and filesystem artifacts.

## 5. PostgreSQL Safety Contract

The harness must satisfy all of these invariants:

- The input URL's backend is PostgreSQL.
- Local runs accept only `localhost`, `127.0.0.1`, or `::1` unless the caller explicitly opts into a remote test server.
- The target database name is generated by the harness, never supplied directly.
- Creation and deletion both validate the exact `lumoralingo_maestro_e2e_[a-f0-9]+` pattern.
- The maintenance connection replaces the database component with a known maintenance database.
- Database identifiers are generated from a restricted alphabet and quoted.
- Cleanup refuses to issue `DROP DATABASE` if ownership validation fails.
- URLs, passwords, auth tokens, inherited provider keys, and request authorization headers are redacted from output.
- The suite never falls back to the repository's normal `DATABASE_URL` after isolated provisioning begins.

The administrative URL resolution order will be explicit:

1. `--postgres-url` CLI argument;
2. `LUMORA_MAESTRO_POSTGRES_URL`;
3. the repository's configured local `DATABASE_URL`, used only as a source of connection coordinates and credentials.

Even in case 3, the configured database is never migrated, truncated, or used as the test target.

## 6. Mobile Flow Contract

Add stable IDs to the Sentence Study UI:

- `sentence-study-screen`;
- `sentence-study-position`;
- `sentence-study-unclear`;
- `sentence-study-clear`.

The mutation flow will:

```text
clear app state
→ open the development client
→ log in with the existing dev-only deterministic prefill
→ pin UI locale to en-US
→ open the Sentence Study catalog
→ choose Mobile E2E Reading Fixture
→ require Sentence 1 and the Clear control
→ tap Clear once
→ require Sentence 2 and an enabled Clear control
```

It must not tap **Unclear**, open lookup, request audio, or invoke another provider-backed action.

The new top-level YAML belongs to an explicit mutation regression bundle so the existing guard that every Maestro flow has an owner remains true. It does not join the default anonymous or ordinary authenticated smoke command because it requires owned PostgreSQL lifecycle setup.

## 7. Command Surface

Planned entry points:

```powershell
# Full lifecycle: preferred command
pnpm test:mobile:learning-mutation-e2e

# Direct Maestro flow for harness development only; requires a prepared isolated runtime
pnpm --filter @lumoralingo/mobile test:e2e:learning-mutation
```

Useful controller options:

```text
--postgres-url <url>          Explicit PostgreSQL administrative coordinates
--device <serial>             Select a device when adb reports more than one
--allow-remote-postgres       Explicit opt-in for a remote non-production test server
--keep-on-failure             Retain redacted local diagnostics; still drop the database
--backend-timeout <seconds>   Override the bounded startup timeout
--skip-metro-start            Require an existing Metro process instead of starting one
```

The normal command should print phase names and safe identifiers, not raw subprocess environments or command lines containing credentials.

## 8. Implementation Files

Expected changes:

- `docs/plans/2026-09-04-isolated-mobile-learning-mutation-e2e.md`
  - this approved plan.
- `scripts/run_mobile_learning_mutation_e2e.py`
  - lifecycle controller, PostgreSQL safety checks, process ownership, API verification, and cleanup.
- a small deterministic setup helper under `scripts/` if keeping application imports out of the controller process is clearer;
- `apps/mobile/maestro/authenticated-learning-mutation.yaml`
  - the state-changing UI flow.
- `apps/mobile/app/study/[id].tsx`
  - stable native selectors only; no product behavior change.
- root and Mobile `package.json`
  - full-lifecycle and direct-flow commands.
- `tests/test_mobile_learning_mutation_e2e.py`
  - fast harness contract tests.
- `tests/test_mobile_maestro_package_scripts.py`
  - ownership and selector guard updates.
- `apps/mobile/maestro/README.md`
  - prerequisites, command tiers, isolation behavior, and failure cleanup.

The implementation may use fewer files if the same boundaries remain testable and readable.

## 9. Automated Coverage

### 9.1 Fast tests

Run without PostgreSQL, Android, or Maestro:

- URL normalization accepts PostgreSQL and rejects all other engines.
- loopback enforcement rejects accidental remote targets by default.
- generated database names satisfy the ownership pattern.
- cleanup rejects malformed or caller-selected names.
- isolated child environments replace application paths and clear provider credentials.
- secret-bearing URLs are rendered redacted in diagnostics.
- API fixture discovery rejects missing or ambiguous fixtures.
- progress verification requires the exact expected state.
- the Maestro package-script guard assigns the new flow to the mutation bundle.
- source guards require stable selectors in the Mobile screen and flow.

### 9.2 Real acceptance run

Run on the connected Android test device with local PostgreSQL:

```powershell
pnpm test:mobile:learning-mutation-e2e
```

A successful run must show:

- migrations completed against a generated database;
- deterministic content and account setup completed;
- Backend and Metro became reachable;
- Maestro observed Sentence 1, tapped Clear, and observed Sentence 2;
- the public API returned the exact expected progress;
- the Backend stopped;
- the generated database no longer exists;
- run-owned temporary directories were removed.

### 9.3 Regression gates

After implementation:

```powershell
uv run pytest tests/test_mobile_learning_mutation_e2e.py tests/test_mobile_maestro_package_scripts.py -q
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile lint
```

The real device suite remains manual or nightly initially. It should become a required gate only after its device/Metro flake rate is measured and acceptable.

## 10. Failure Diagnostics

On failure, preserve enough information to identify the failing boundary without leaking user content or secrets:

- current lifecycle phase;
- generated run ID and redacted database host/name;
- Backend exit code;
- bounded tail of Backend and Metro logs;
- Maestro's normal failure artifacts;
- the status code and safe shape mismatch for API assertions;
- cleanup results for processes, adb mappings, database, and directories.

Do not print:

- PostgreSQL passwords;
- JWT access or refresh tokens;
- provider credentials;
- full authorization headers;
- arbitrary Backend exception bodies as product-level explanations.

## 11. Extension Path

After the first mutation flow is stable, extend the same harness one vertical slice at a time:

1. Sentence Study **Unclear** evidence with a deterministic local explanation stub, then API verification.
2. Sentence Review rating transition, verified through review queue/stats APIs.
3. Reading unfamiliar/mastery mutation, verified through vocabulary APIs.
4. Content progress resume across an app restart.
5. Account isolation: the same source has independent state for a second fixture account.
6. Idempotency and retry behavior under a deliberately repeated client request.

Each extension must keep provider traffic disabled and must define an exact public-API postcondition before adding UI steps.

## 12. Non-Goals

- Testing production or a shared staging database.
- Reusing or cleaning a developer's normal account data.
- Calling real AI, speech, image, OCR, or transcription providers.
- Making Maestro part of the fast PR gate immediately.
- Covering every learning domain in the first implementation.
- Replacing backend unit/integration tests or Mobile component tests.
- Using direct SQL as proof that a client-visible mutation works.

## 13. Acceptance Criteria

The implementation is complete when:

- one command owns the full isolated lifecycle;
- every run uses a newly generated PostgreSQL database and isolated filesystem roots;
- destructive cleanup is prefix-guarded and runs on all exit paths;
- inherited external-provider credentials cannot be used;
- the Mobile flow uses stable IDs and performs exactly one Clear mutation;
- the UI advances to Sentence 2;
- an authenticated public API reports exactly one persisted Clear result;
- fast safety/contract tests pass;
- the connected-device acceptance run passes;
- no Backend process, generated database, adb mapping, or temporary fixture directory is leaked after the successful run.

## 14. Implementation Verification

The completed implementation passed the following local gates on 2026-09-04:

```powershell
uv run pytest tests/test_mobile_learning_mutation_e2e.py tests/test_mobile_maestro_package_scripts.py tests/test_seed_mobile_e2e_content.py -q
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
pnpm test:ci
maestro check-syntax apps/mobile/maestro/authenticated-learning-mutation.yaml
pnpm test:mobile:learning-mutation-e2e
```

The real-device run used Maestro 2.10.0 and the connected Android test phone. It observed Sentence 1, submitted one Clear response, observed Sentence 2, and then read the exact `1 studied / 1 clear / 0 unclear / current index 1` result through the authenticated Backend API. The post-run checks found zero `lumoralingo_maestro_e2e_*` databases and zero retained run directories; the pre-existing Metro and adb reverse mappings were preserved.
