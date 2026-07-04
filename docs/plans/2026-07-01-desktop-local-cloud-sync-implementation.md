# Desktop Local-Only Architecture Realignment Plan

> This plan supersedes the earlier "Electron localStore + bounded Local workspace" implementation direction. The architecture gate has been accepted for the current implementation slice: ordinary Desktop Local-Only now targets the FastAPI sidecar plus SQLite through an explicit PostgreSQL/SQLite compatibility layer.

> Current implementation scope: prove and wire the SQLite compatibility slice without claiming full Local-Only parity. New production-code slices after this one still need the per-slice definition template and verification assignment below before implementation starts.

## Goal

Realign Desktop Local-Only to:

```text
Renderer
  -> same API/domain contracts
FastAPI sidecar
  -> existing service layer
Repository / DB compatibility layer
  -> PostgreSQL for Cloud/Self-Hosted
  -> SQLite for ordinary Local-Only
Electron main
  -> runtime host, process/env/path/security/diagnostics
```

The next stage is not to add more offline features. The next stage is to prove whether ordinary Local-Only can use SQLite as the main business database while reusing the Python backend/service/API layer. Ordinary Local-Only must support users who do not install PostgreSQL, Docker, or any external database service; managed local PostgreSQL is not a current implementation path.

Approved direction from review:

- Use SQLite for ordinary Local-Only only through a deliberate backend compatibility layer, not a blind `DATABASE_URL` switch.
- Keep complex domain logic in Python/backend-style services so existing Python functionality can be reused.
- Keep Electron main focused on runtime hosting, paths, process lifecycle, approved file IPC, settings bootstrap, and diagnostics.
- Preserve the existing product function set as much as practical; do not design Local-Only as a permanently smaller product.
- Treat current Electron local-store business data and code as prototype material that may be discarded or retired.
- Include podcast favorites, playlists, OPML, dictionary artifact registry, and provider-gated AI/voice/OCR/transcription in the local contract.
- Support the no-external-database scenario; do not require user-installed or app-managed PostgreSQL.

## References

- Design doc: `docs/plans/2026-07-01-desktop-local-cloud-sync-design.md`
- Desktop runtime playbook: `docs/playbooks/desktop-runtime-release.md`
- Database playbook: `docs/playbooks/database-management.md`
- Backend database entry: `app/core/db.py`
- Backend app factory/readiness: `app/app_factory.py`
- Backend settings: `app/config.py`
- Desktop main process startup: `apps/desktop/src/main/index.ts`
- Desktop backend launcher: `apps/desktop/src/main/managedBackend.ts`
- Desktop preload contract: `apps/desktop/src/shared/ipc.ts`
- Web runtime/auth boundary: `apps/web/src/context/DesktopRuntimeContext.tsx`, `apps/web/src/context/AuthContext.tsx`, `apps/web/src/components/ProtectedRoute.tsx`
- Current Local-Only home/dashboard code: `apps/web/src/components/desktop/LocalOnlyHome.tsx`, `apps/web/src/views/NavDashboard.tsx`
- Current Electron profile/bootstrap store: `apps/desktop/src/main/desktopProfileStore.ts`, `apps/desktop/src/main/desktopProfileStoreSchema.ts`

## Guardrails

- Do not keep expanding Electron `localStore` for business persistence.
- Do not keep Local-Only on a separate `Local workspace` product path.
- Do not hide normal `/nav` product collections only because the runtime mode is Local-Only.
- Do not scatter page-level `if localOnly then IPC else API` branches as the long-term architecture.
- Do not set `DATABASE_URL=sqlite` for production Local-Only without the compatibility spike, local baseline schema, and service tests.
- Do not move complex review/content/podcast/dictionary/learning logic into React or Electron main.
- Do not package PostgreSQL during this stage.
- Do not treat managed local PostgreSQL as the near-term fallback for ordinary Local-Only.
- Do not build Cloud merge execution or upload workers during this stage.
- Do not claim full offline parity until every included route has capability state, local read/write behavior, provider behavior, and tests.

## Current State To Preserve And Correct

### Keep

- Desktop runtime mode including `unset`, `cloud`, `local-only`, and `self-hosted`.
- First-run selection concepts and explicit local profile identity.
- Provider settings/capability model for AI, voice, OCR, transcription, and realtime captions.
- Local backup/export classification, especially default exclusion of media bodies.
- Route capability registry direction.
- Existing local adapters/tests as requirements evidence.

### Adjust

- `ProtectedRoute` must stop replacing `/nav` with `LocalOnlyHome` as the target architecture.
- `NavDashboard` must not collapse into a few Local-Only cards as the final product.
- Route blocking must accept a valid local profile and render capability states in place.
- Account/profile UI should show `Local Profile` and binding/import state, not force cloud login.
- Settings should be the main surface for Local/provider/dictionary/backup/future sync configuration.

### Rehome Or Retire

- Electron `localStore` tables for learning, progress, review, podcast, dictionary, annotations, and backup are prototype/validation artifacts, not the long-term business backend.
- Prototype local data does not need migration because the product has not shipped to customers.
- Deprecated Electron business-storage code can be removed after the Python-side SQLite owner exists.
- Business persistence should move to Python sidecar repositories if SQLite compatibility succeeds.
- Electron main keeps platform responsibilities: runtime host, sidecar lifecycle, settings snapshot, approved path/file IPC, secure preload, diagnostics, log export.

## Milestone 0: Architecture Realignment Gate

**Status:** Accepted; implementation has moved into the first SQLite compatibility slice.

**Purpose:** Make the docs and execution target unambiguous before further implementation.

**Deliverables:**

- Design doc states unified Local-Only product shape.
- Implementation plan states that Electron localStore business expansion is paused.
- SQLite compatibility spike is defined.
- Existing dirty implementation is classified as keep/adjust/rehome.
- Managed local PostgreSQL is explicitly out of the current ordinary Local-Only plan.
- The first SQLite spike gate is selected.
- Prototype localStore data retention is explicitly not required.

**Exit criteria:**

- A future implementer can answer:
  - What does Local-Only look like to users?
  - Which layer owns business persistence?
  - What must be proven before SQLite becomes the ordinary Local-Only DB?
  - Which current changes are prototypes vs final boundaries?
  - What happens if the SQLite spike exposes blockers without defaulting to managed local PostgreSQL?
  - Which route states are acceptable before full Local-Only parity?
  - Which provider-backed features require explicit user setup?
  - Which contracts must remain mobile-compatible?

## Milestone 0.5: Documentation Completion Gate

**Purpose:** Finish alignment before broad Local-Only expansion resumes.

**Deliverables:**

- Design doc contains the final user journeys for Cloud, Local-Only, Self-Hosted, Local-to-Cloud, and provider-enabled Local-Only users.
- Design doc contains the local feature scope matrix.
- Design doc states that default backup excludes media bodies and that a future media archive is a separate explicit action.
- Implementation plan contains the approved direction from review.
- Implementation plan contains a per-slice definition template.
- Implementation plan contains contract-level verification expectations before desktop E2E assembly.

**Exit criteria:**

- A reviewer can tell whether a proposed implementation belongs in Electron main, Python sidecar, repository compatibility layer, renderer/shared hooks, or provider adapters.
- A reviewer can tell whether a feature is `available_local`, `available_cached`, `queued_local`, `requires_network`, `requires_cloud_or_self_hosted`, `requires_provider_setup`, or `not_supported_yet`.
- A reviewer can tell which tests prove service/API parity, which prove DB-helper semantics, and which only prove desktop wiring.

**Non-goal:** Do not treat this documentation gate as approval for broad feature expansion or Cloud merge execution. Production code in the current slice must stay limited to architecture realignment, SQLite compatibility seams, unified Local-Only routing, and the tests that prove those contracts.

### Documentation Gate Review Checklist

Use this checklist before moving from documentation to implementation:

- Product shape: Local-Only enters `/nav`, uses the normal app shell, and shows `Local Profile`.
- Ownership: Python sidecar and repository/DB compatibility layer own business persistence; Electron main owns only runtime/platform responsibilities.
- Database decision: SQLite is the ordinary Local-Only path; managed local PostgreSQL is out of scope unless a future architecture decision changes the no-external-database requirement.
- Scope: favorites, playlists, OPML, dictionary artifact registry, backup/export, and provider-gated AI/voice/OCR/transcription are represented in the local contract.
- Provider UX: provider-backed routes are setup-required or not-supported-yet until both provider configuration and route adapter exist.
- Dictionary UX: the user selects dictionary directories, but runtime lookup only loads supported normalized DB artifacts.
- Backup UX: the default backup excludes media bodies; any media archive is a separate future action.
- Mobile contract: shared hook/domain payloads avoid Electron IPC types, raw local paths, and platform-specific secrets.
- Verification: lower-layer DB/repository/service tests must prove behavior before desktop E2E is used as assembly evidence.

### Architecture Gate Decision Record

Before implementation resumes, record the following decision as accepted in the review notes or PR description:

```text
Decision:
  Ordinary Desktop Local-Only uses the Python FastAPI sidecar plus SQLite through a
  PostgreSQL/SQLite compatibility layer. It does not use Electron main as the
  business persistence owner and does not package or manage PostgreSQL.

Accepted consequences:
  - service/API contracts stay as close as possible to Cloud/Self-Hosted
  - compatibility work belongs in DB helpers, repositories, schema baseline, and query adapters
  - Electron localStore business prototype data can be discarded
  - provider-backed features are setup-required until user configuration and route adapters exist
  - route capability states are visible in the normal product shell
  - full parity is not claimed until route and service tests prove it
```

### Ready-To-Implement Checklist

Do not start a new production-code slice after the current SQLite compatibility slice until all items are true:

- The slice has a completed definition template from Milestone 4.
- The Cloud/PostgreSQL reference behavior is named.
- The public API/service signatures that must remain stable are listed.
- The local repository/schema owner is clear.
- The route capability state is clear for unavailable, provider-required, and network-required cases.
- The mutation class and future merge rule are defined for any local write.
- Provider behavior is explicit for AI, voice, OCR, transcription, and realtime caption interactions.
- Mobile-compatible payload constraints are checked.
- Tests are assigned to DB helper, repository, service/API, renderer/shared hook, and desktop wiring levels.
- Any unsupported or deferred behavior is written as a known gap, not hidden in implementation assumptions.

## Milestone 1: Product UX Correction

**Purpose:** Align the visible desktop product with the target before adding more offline depth.

**Files likely involved:**

- `apps/web/src/components/ProtectedRoute.tsx`
- `apps/web/src/views/NavDashboard.tsx`
- `apps/web/src/components/desktop/LocalOnlyHome.tsx`
- `apps/web/src/context/DesktopRuntimeContext.tsx`
- `apps/web/src/context/AuthContext.tsx`
- `apps/web/src/views/SettingsPage.tsx`
- `apps/web/src/utils/offlineCapabilities.ts`

**Expected behavior:**

- Local-Only with a valid local profile enters `/nav`.
- `/nav` uses the normal unified dashboard layout.
- Local-Only collections remain visible where a capability state can explain availability.
- Account/profile UI displays `Local Profile`.
- Settings contains Local/provider/dictionary/backup/future sync configuration.
- Unsupported features show `requires_network`, `requires_cloud_or_self_hosted`, `requires_provider_setup`, or `not_supported_yet`.

**Tests to add/update:**

- Route guard test: Local-Only `/nav` renders the unified dashboard, not `LocalOnlyHome`.
- Dashboard behavior test: Local-Only does not hide normal collection groups solely due to runtime mode.
- Capability test: unsupported route renders requirement state instead of cloud login.
- Settings behavior test: provider/dictionary/backup/future sync configuration is visible in Local-Only.

**Non-goal:** Do not add new local feature implementations in this milestone.

## Milestone 2: SQLite Compatibility Spike

**Purpose:** Decide whether SQLite can be the ordinary Local-Only primary business DB through the Python sidecar.

### Task 2.1: Inventory PostgreSQL-Specific Usage

Start from the current scan categories and keep the inventory in the spike notes:

- `sqlalchemy.dialects.postgresql.insert`
- `postgresql_where`
- `with_for_update()` and `skip_locked`
- `date_trunc` and `timezone(...)`
- direct `asyncpg`
- PostgreSQL JSONB in migrations
- Alembic `postgresql_using`
- PostgreSQL-specific constraints or indexes

Record each usage as one of:

```text
portable_with_helper
repository_specific_adapter
sqlite_alternative_required
postgres_only_feature
not_in_local_only_scope
```

### Task 2.2: Define Backend DB Compatibility Seams

Create the design before changing service behavior:

| Seam | Expected Shape |
| --- | --- |
| `app/db/capabilities.py` | Dialect capabilities: dialect, JSONB, upsert, partial index, `FOR UPDATE`, advisory locks, strict tables |
| `app/db/types.py` | `AppUUID`, `AppJSON`, `AppDateTime`, `AppEnum`, `AppBoolean`, and any array/vector alternatives |
| `app/db/upsert.py` | PostgreSQL and SQLite insert/upsert helper selection |
| `app/db/indexes.py` | `postgresql_where`/`sqlite_where` helper |
| Repository adapters | Domain methods hide dialect-specific queries from services |
| SQLite pragmas | `foreign_keys=ON`, `journal_mode=WAL`, `busy_timeout`, short transaction rules |

Service code should call repository methods such as `progress_repo.upsert_cursor(...)` or `review_repo.claim_due_items(...)`, not inline dialect checks.

### Task 2.3: Define SQLite Local Baseline Schema

Do not replay the whole historical PostgreSQL Alembic chain against SQLite.

Plan:

1. Define a SQLite baseline schema for new Local-Only installs.
2. Stamp the local DB to a schema marker aligned with the current app version.
3. Keep PostgreSQL on the existing migration history.
4. Require future migrations after the baseline to be explicit about PostgreSQL and SQLite.
5. Use strict validation and, where practical, SQLite `STRICT` tables.

The schema should model the same business concepts as the cloud backend where possible. Avoid adding `_local` suffixes to every concept if the ORM/repository can remain shared; use local-specific tables only for local-only artifacts, outbox, conflicts, and device-local metadata.

### Task 2.4: Service Test Gates

The first approved SQLite spike gate is:

```text
reading progress/content cursor
Sentence Study local progress
sentence review SM-2 scheduling/completion
provider-gated AI paths
```

This first gate is intentionally smaller than the full product surface, but it is not a reduced-product decision. It is the first proof point before extending the same backend-style SQLite path to the rest of the existing function set.

Minimum SQLite service gates:

- app startup/readiness with local DB path injection
- local profile bootstrap and cloud binding state
- content source/library metadata
- reading progress and content progress cursors
- Sentence Study local progress and provider-gated AI behavior
- sentence review SM-2 scheduling/completion
- vocabulary logs, proficiency, unfamiliar/weak-point read models
- reading content-review queue/session completion
- podcast feed metadata, progress, favorites, playlists, OPML import/export
- dictionary artifact registry and normalized runtime DB lookup
- processing job/artifact persistence for OCR/transcription/AI without bundled providers
- backup/export and future merge preview counts

Each gate should state whether it reuses an existing backend test, needs a new SQLite fixture, should become a dual-backend parity test, or is currently covered only by web/Electron prototype tests.

Test shape should be layered instead of only end-to-end:

- Keep public API route payloads and service method signatures unchanged unless the contract itself is intentionally revised.
- Put domain behavior examples in shared service/repository tests that can run with PostgreSQL and SQLite backends.
- Use PostgreSQL results as the reference for existing behavior, then assert the SQLite backend returns the same observable API/service result for the same fixture and mutation sequence.
- Cover DB-specific semantics at the repository/helper layer, such as upsert conflict handling, JSON payload round-trip, partial-index uniqueness, lock/claim behavior, and timestamp normalization.
- Keep renderer/desktop tests focused on routing, capability states, runtime mode bootstrap, and sidecar wiring after the backend contract tests prove the local persistence semantics.

Contract-level verification should be decomposed:

1. DB helper tests prove PostgreSQL and SQLite dialect behavior for upsert, partial indexes, JSON payloads, timestamp normalization, local schema marker, and lock/claim alternatives.
2. Repository tests prove domain persistence behavior with the same fixtures against PostgreSQL and SQLite where practical.
3. Service/API tests prove public payloads and method signatures stay stable while the backing database changes.
4. Renderer/shared-hook tests prove Local-Only routes show the right capability state and do not leak Electron-specific types into shared contracts.
5. Desktop wiring tests prove Electron injects the selected runtime mode and local database path into the sidecar.

Do not use a passing desktop E2E flow as the first proof of correctness. Desktop E2E should assemble already-proven lower layers.

Automated verification matrix:

| Layer | What To Keep Stable | PostgreSQL Evidence | SQLite Evidence | Proves | Does Not Prove |
| --- | --- | --- | --- | --- | --- |
| DB helper | helper function signature and conflict/locking semantics | helper compiles or executes against PostgreSQL dialect/fixture | helper compiles or executes against SQLite dialect/fixture | dialect differences are contained | domain behavior is correct |
| Repository | domain method signature and returned domain shape | same fixture and mutation sequence against PostgreSQL | same fixture and mutation sequence against SQLite | persistence semantics are equivalent | route UX is correct |
| Service/API | public service method and HTTP payload shape | existing PostgreSQL-backed service/API tests remain green | same service/API cases pass with SQLite-backed repositories | backend contracts remain stable while DB changes | desktop runtime wiring is correct |
| Renderer/shared hook | hook contract and capability state shape | remote/provider path still renders normal states | Local-Only path renders local/provider/network states | UI contract does not fork by database | persistence is durable |
| Desktop wiring | runtime mode and sidecar env contract | Cloud/Self-Hosted env still points to configured backend | Local-Only env injects SQLite path and mode | assembly selects the intended backend | service semantics are equivalent |
| E2E smoke | user journey entry points | Cloud/Self-Hosted journey still enters normal app | Local-Only journey enters `/nav` with local profile | layers are assembled coherently | lower-layer parity if those tests are missing |

Failure handling:

- If DB helper tests fail, do not work around the issue in feature services; fix or redesign the helper.
- If repository parity fails, decide whether the behavior must be identical, repository-specific, or out of Local-Only scope.
- If service/API signatures must change, update the contract explicitly before touching renderer code.
- If SQLite passes but PostgreSQL is not available in local automation, document the missing PostgreSQL fixture and avoid claiming full parity.
- If desktop E2E fails while lower layers pass, treat it as wiring/runtime UX work, not proof that the DB strategy is invalid.

### Task 2.5: Run The Decision Spike

Expected commands will depend on the final test harness. The first pass should include backend-focused tests with a SQLite URL and any existing relevant service tests, not only web adapter tests. Where a PostgreSQL fixture is available, run the same contract suite once against PostgreSQL and once against SQLite; if PostgreSQL is unavailable locally, the SQLite run can still land with documented coverage gaps, but it must not be described as full parity proof.

Example shape:

```powershell
uv run pytest tests/test_sm2_core.py -v
uv run pytest tests/test_user_activity_service_unit.py -v
uv run pytest tests/test_review_command_service_unit.py -v
uv run pytest tests/test_readyz.py -v
```

Add new SQLite-specific integration tests only after the fixture strategy is clear. The current fast pytest setup already uses SQLite in places, but that is not sufficient proof for Desktop Local-Only because it bypasses production migrations and does not cover the full sidecar/local DB contract.

## Milestone 3: SQLite Feasibility Decision

Continue with SQLite for ordinary Local-Only if:

- compatibility changes stay mostly in DB helpers, repository/query adapters, and baseline schema
- JSON/JSONB usage is mostly payload storage or can be converted into generated columns/read models
- upserts and partial indexes are handled cleanly through helpers
- `FOR UPDATE` and queue-style behavior can be replaced locally without business-service forks
- core service tests pass under SQLite
- the backup/export story is simple and reliable

Do not choose managed local PostgreSQL as an automatic fallback in this plan. If SQLite feasibility fails, record the exact blocker and request a new architecture decision. The current product requirement is ordinary Local-Only without a user-installed or app-managed database service.

Blocker patterns to record:

- compatibility changes spread into many content/review/podcast/dictionary/learning services
- local behavior depends on PostgreSQL JSONB containment/update, GIN/GiST/trigram/full-text search, advisory locks, or `FOR UPDATE SKIP LOCKED`
- future migrations become hard to reason about in dual dialects
- SQLite dynamic typing or concurrency creates data that will be hard to import into Cloud later

If a future architecture redecision reopens managed local PostgreSQL, document the packaging obligations before implementation:

- bundled binaries per OS/architecture
- process lifecycle and port/path management
- `PGDATA` initialization and upgrades
- backup/restore and diagnostics
- signing/notarization/AV implications
- crash recovery and user support

## Milestone 4: Rehome Current Local Persistence

Entry condition: Milestone 3 confirms SQLite is feasible for ordinary Local-Only.

**Purpose:** Move long-term business persistence out of Electron `localStore` and into Python repositories backed by SQLite.

**Approach:**

1. Remove or ignore Electron `localStore` business prototype data; no customer migration is required.
2. Add Python-side local repositories and schema baseline for one domain slice.
3. Route renderer/domain adapters to the same API contracts used by Cloud/Self-Hosted where possible.
4. Discard prototype local data unless a test fixture needs it as requirements evidence.
5. Remove Electron IPC methods that expose business storage once the Python path is authoritative.

Recommended first slices after the spike:

1. Local profile + settings read model + backup metadata.
2. Reading progress/content cursor.
3. Sentence Study + sentence review.
4. Podcast feed/progress/favorites/playlists/OPML.
5. Dictionary artifact registry and lookup.

Do not attempt all domains in one implementation slice. The target is still to cover the existing product function set as much as possible; the slices are a sequencing mechanism to keep compatibility and tests reviewable.

Each slice should use this definition template before code changes:

```text
Slice:
User-visible behavior:
Existing Cloud/PostgreSQL reference behavior:
Local repository/schema changes:
API/service signatures that must remain stable:
Provider behavior:
Mobile-compatible payload shape:
Local mutation class:
Future merge rule:
Route capability states:
Tests:
  - DB helper:
  - repository:
  - service/API:
  - renderer/shared hook:
  - desktop wiring:
Known gaps:
```

Slices that mutate user state must define the mutation class before storage is implemented. Slices that touch provider-backed features must define whether the state is `requires_provider_setup`, `not_supported_yet`, or usable with a configured local/remote provider.

### First Slice Recommendation

Use the SQLite compatibility spike as the first real implementation slice, not a user-visible feature expansion. The slice should cover:

- local DB path injection and startup/readiness
- DB capability helpers and SQLite pragmas
- upsert/partial-index/JSON/timestamp helper behavior
- reading progress/content cursor persistence
- Sentence Study progress and sentence review SM-2 persistence
- provider-gated AI behavior without bundled providers

This slice is considered complete only when the same service/API behavior can be explained against the PostgreSQL reference path and the SQLite path. If PostgreSQL is not available in local automation, document that gap and keep the claim limited to SQLite compatibility evidence, not full dual-backend parity.

## Milestone 5: Unified Local-Only Domain Expansion

Entry condition: persistence owner is decided and the first domain slice has service tests.

Each feature slice must define:

- domain adapter contract
- local repository/schema changes
- route capability state
- local mutation class and future merge rule
- provider behavior if applicable
- mobile-compatible payload shape
- tests at service and renderer levels

Provider-backed features remain disabled or setup-required until their provider adapter exists. A configured provider changes the state from `requires_provider_setup` only if the local route adapter also exists; otherwise it becomes `not_supported_yet`.

## Milestone 6: Sync And Merge Contracts

Entry condition: local persistence is stable enough to produce merge preview counts.

Before any upload worker exists, specify:

- endpoint path
- auth requirements
- `client_mutation_id` idempotency
- payload per mutation class
- success and duplicate responses
- retryable and permanent errors
- server-side dedupe storage
- merge semantics and conflict response shape
- media/body upload policy

Local-Only to Cloud must support:

- export before merge
- log in without uploading local data
- merge selected learning data
- keep local data local
- later import/merge action from Settings

## Milestone 7: Documentation And Verification

Update after the architecture decision:

- `apps/desktop/README.md`
- `docs/desktop-development.md`
- `docs/playbooks/desktop-runtime-release.md`
- backend database/local DB playbook if the SQLite path is approved

Verification should match the work actually done. For this realignment-only stage, documentation review and contradiction searches are enough. For later implementation slices, run targeted backend, desktop, and web tests.

## Current Contradiction Checks

When this plan changes, run searches like:

```powershell
rg -n "Electron-owned desktop-local SQLite store|Electron main owns local persistence|Choose managed local PostgreSQL if|managed local PostgreSQL remains a fallback|SQLite vs Managed PostgreSQL" docs/plans
rg -n "localStore" docs/plans/2026-07-01-desktop-local-cloud-sync-implementation.md
```

Any remaining reference should either be part of the current-state inventory, explicitly marked as prototype/superseded, or describe the future-only redecision path for managed local PostgreSQL.

## Releaseable Gates

1. UX correction can ship without deeper offline persistence if Local-Only uses unified `/nav` and capability states.
2. SQLite compatibility spike can ship as engineering validation without user-visible feature expansion.
3. Local business persistence migration can start only after the SQLite feasibility decision.
4. Sync/merge execution can start only after mutation and conflict contracts are approved.
5. Full offline parity claims require route-by-route capability tests and service-level local persistence tests.
