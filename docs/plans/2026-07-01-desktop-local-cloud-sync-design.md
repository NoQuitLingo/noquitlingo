# Desktop Local, Cloud, And Self-Hosted Runtime Design

## Decision Status

This document was realigned after the first Desktop Local-Only implementation slice exposed a product and architecture mismatch.

The old direction treated Local-Only as a separate "Local workspace" backed by an Electron-main local store. That is no longer the target. The target is:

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

SQLite is the committed ordinary Desktop Local-Only direction, but only through a deliberate PostgreSQL/SQLite compatibility layer. The product requirement is to support users who do not install PostgreSQL, Docker, or any external database service. Managed local PostgreSQL is not part of the current implementation plan; it can only be reconsidered through a later explicit architecture decision if the no-external-database requirement changes.

Confirmed review decisions:

- Local-Only is expected to preserve the existing product function set as much as practical, not become a reduced workspace.
- AI, voice, OCR, transcription, and realtime caption features are available only after the user configures an appropriate provider.
- Mobile-compatible contracts must be considered now, even though the first runtime target is desktop.
- Podcast favorites, playlists, and OPML import/export are in Local-Only scope.
- The official installer does not bundle dictionaries; local dictionaries must come from user-selected compatible runtime DB artifacts or an explicit future import/conversion job.
- Prototype Electron local-store data may be discarded because there are no customer migration obligations yet.
- Ordinary users must not need PostgreSQL, Docker, or an app-managed database service.

Review traceability:

| Decision | Where It Is Defined |
| --- | --- |
| Local-Only uses the unified product home instead of a separate workspace | Product Shape, Unified Local-Only Experience, Product Interaction Contract |
| Business logic belongs in Python/backend-style services | Technical Architecture, Existing Implementation Inventory |
| Ordinary Local-Only uses SQLite through compatibility work, not managed PostgreSQL | Data Authority Model, SQLite Compatibility Spike, First Implementation Defaults |
| Provider-backed AI/voice/OCR/transcription require user configuration | User Journeys, Provider Settings And Processing, Local Feature Scope Matrix |
| Contracts must stay mobile-compatible from the beginning | Domain Adapter And Mobile Contract, Provider Settings And Processing |
| Favorites, playlists, and OPML are Local-Only scope | Core Services To Validate Under SQLite, Local Feature Scope Matrix |
| Dictionaries are not bundled and lookup uses normalized runtime DB artifacts | Dictionary Runtime Decision |
| Default backup excludes media bodies; media archive is future explicit action | Backup And Media Archive Clarification |
| Cloud import/merge never runs automatically | Offline Mutation And Merge Classes |

## Context

LumoraLingo will be AGPL-3.0 open source while also offering official free and paid hosted services. The desktop release should support ordinary users who download an `.exe`, technical users who self-host with Docker, and privacy-focused users who prefer local-only data.

The packaged desktop runtime already has a Python/FastAPI sidecar path, but the product is not yet self-contained for ordinary Local-Only users because the cloud/self-hosted backend assumes PostgreSQL. The first Local-Only implementation added a desktop runtime mode, local profile, provider capability settings, local backup/export, and many Electron local-store backed adapters. That work proved useful requirements, but it also made the wrong long-term boundary visible: complex learning/content/podcast/dictionary logic should not continue accumulating in React or Electron TypeScript.

The product target is a unified LumoraLingo desktop experience. Local-Only should feel like the same app with a local profile and local database, not like a separate reduced workspace.

## Goals

- Let ordinary users download the desktop release and use LumoraLingo without installing PostgreSQL or Docker.
- Make Local-Only enter the unified product home at `/nav`; do not create a separate Local workspace as the primary experience.
- Maximize reuse of the existing Python backend, service layer, API contracts, tests, and domain model.
- Keep complex business logic in Python/backend-style services, not in React or Electron main.
- Use SQLite as the priority candidate for ordinary Local-Only after a compatibility spike proves it can preserve core service semantics.
- Keep PostgreSQL as the authoritative database for official Cloud and Self-Hosted deployments.
- Do not require ordinary Local-Only users to install or run PostgreSQL, Docker, or a managed database runtime.
- Preserve the existing product function set as much as possible in Local-Only by moving backend-style persistence to SQLite instead of accepting a permanently reduced local workspace.
- Avoid accidental upload of local user files, media, provider payloads, or sensitive local data.
- Preserve mobile-compatible contracts from the beginning, even if the first implementation target is desktop.

## Non-Goals For This Realignment Stage

- Do not continue adding new offline feature implementations.
- Do not continue expanding Electron `localStore` business tables.
- Do not implement Cloud merge execution.
- Do not package PostgreSQL.
- Do not use managed local PostgreSQL as a near-term fallback.
- Do not preserve or migrate Electron `localStore` prototype data; there are no customer data migration obligations yet.
- Do not rewrite large UI surfaces.
- Do not claim full offline parity until route capability, local write behavior, provider behavior, and tests exist.

## Product Shape

### First-Run Mode Selection

Desktop first launch should present three choices. The persisted runtime mode starts as `unset`; Cloud may be visually recommended, but the app must not silently choose it before the user acts.

1. **LumoraLingo Cloud**
   - Uses the official hosted backend and official account system.
   - The official cloud API origin must be an explicit release/runtime configuration value.
   - Learning data sync is enabled after login according to product policy.
   - Local cache/outbox may exist for resilience, but PostgreSQL remains the cloud authority.
   - Media files remain local unless a separate upload feature is explicitly confirmed.

2. **Local-Only**
   - Creates or loads a local profile identity.
   - Starts the normal desktop product shell and lands on `/nav`.
   - Uses the Python FastAPI sidecar and existing service/API concepts where possible.
   - Stores ordinary local business data in SQLite only after the compatibility spike proves the service layer can run against it.
   - Targets the existing product function set instead of a separate reduced Local workspace.
   - Shows account UI as `Local Profile`, not as an unauthenticated cloud account.
   - Has no cloud upload by default.
   - If the user later logs into Cloud, the app must recognize the local profile and offer an explicit import/merge flow before any upload.

3. **Self-Hosted**
   - Lets the user enter a backend origin for their Docker/VPS/NAS deployment.
   - Uses that backend's PostgreSQL database as the remote authority.
   - Desktop may still keep local cache/outbox state for resilience.
   - Sync rules match Cloud mode, but data goes to the user's own backend.

### Unified Local-Only Experience

Local-Only is not a separate product shell.

- `/nav` remains the entry home in Local-Only.
- The app shell, navigation, route structure, and high-level interaction model should match Cloud/Self-Hosted.
- Account/profile UI shows `Local Profile` and later can show Cloud binding/import state.
- Settings owns Local/provider/dictionary/backup/future sync configuration.
- Feature entries should stay in their normal locations whenever possible.
- Unsupported or not-yet-local features should render a capability state in place, not disappear into a different workspace.
- Login prompts must not appear for Local-Only users when a valid local profile exists.

Capability states should be consistent across routes:

```text
available_local
available_cached
queued_local
requires_network
requires_cloud_or_self_hosted
requires_provider_setup
not_supported_yet
```

Network-backed discovery surfaces, such as podcast search or remote catalogs, may show cached/stale data or a network requirement. They should not fail as if the user is accidentally logged out.

### User Journeys

**Ordinary Cloud user**

1. Installs desktop.
2. Chooses LumoraLingo Cloud.
3. Logs in or creates an account.
4. Lands on the normal `/nav` home.
5. Uses normal cloud-backed learning, content, podcast, review, and provider-backed features.
6. Local cache/outbox improves resilience, but PostgreSQL remains the cloud authority.

**Privacy-first Local-Only user**

1. Installs desktop.
2. Chooses Local-Only.
3. The app creates or loads a local profile.
4. The user lands on the same `/nav` home, with account UI showing `Local Profile`.
5. Reading, Sentence Study, review, vocabulary, podcast library, favorites, playlists, OPML, dictionaries, and backup appear in their normal product locations when the local contract exists.
6. Provider-backed features show setup-required states until the user configures a local or remote provider.
7. Data stays local unless the user explicitly starts export, provider processing, or future Cloud import/merge.

**Self-hosted user**

1. Installs desktop.
2. Chooses Self-Hosted.
3. Enters a backend origin.
4. Uses that server's PostgreSQL database as the authority.
5. Local cache/outbox can support resilience, but sync goes to the user's own backend.

**Local-Only user who later wants Cloud**

1. Starts in Local-Only with a local profile.
2. Later signs into Cloud.
3. The app recognizes the local profile and does not upload automatically.
4. The user sees a merge/import preview grouped by mergeable, metadata-only, local-only, optional-upload, and conflict data.
5. The user can export first, merge selected learning data, log in without uploading local data, or keep using Local-Only.

**Provider-enabled Local-Only user**

1. Starts in Local-Only.
2. Opens Settings and configures AI, voice, OCR, transcription, or realtime caption provider settings.
3. The feature remains unavailable if the route itself does not have a local adapter yet.
4. When both provider and route adapter exist, the user can invoke the feature with clear privacy/network state.
5. Provider job state and artifacts persist locally; remote provider calls send selected content only when the configured provider requires it.

## Technical Architecture

### Runtime Responsibilities

| Layer | Responsibility |
| --- | --- |
| Renderer | Product UI, shared hooks, route capability states, same API/domain contracts across modes |
| FastAPI sidecar | Local HTTP API, existing service layer, domain orchestration, validation, jobs |
| Repository / DB compatibility layer | Dialect-specific SQLAlchemy helpers, repositories, query semantics, migrations |
| PostgreSQL | Cloud and Self-Hosted authority |
| SQLite | Ordinary Local-Only candidate business database after compatibility spike |
| Electron main | Runtime host, process lifecycle, env/path injection, secure preload, file dialogs, diagnostics, approved platform IPC |

Electron main should not become the business backend. It can own platform-only state such as desktop settings snapshots, runtime mode bootstrap, userData paths, log export, process lifecycle, file picker operations, and diagnostic bundles. Business persistence for content, learning, review, vocabulary, podcast, dictionary, provider jobs, backup, and future sync should live behind the Python sidecar and repository layer once the SQLite path is approved.

### Data Authority Model

PostgreSQL remains the authoritative database for official Cloud and Self-Hosted deployments.

Ordinary Desktop Local-Only should be validated as:

```text
FastAPI sidecar
  -> existing services
  -> repository / DB compatibility layer
  -> sqlite+aiosqlite local database
```

This is not the same as setting `DATABASE_URL=sqlite:///local.db` and hoping the existing app works. SQLite support must be a formally supported second database backend with explicit type, upsert, index, migration, locking, and test coverage.

Managed local PostgreSQL is deliberately out of scope for the current ordinary Local-Only plan. If SQLite compatibility proves much harder than expected, the next step is to record the blocker and redesign or reprioritize the SQLite compatibility work. Packaging PostgreSQL would require a separate product/architecture redecision because it violates the current no-external-database user requirement.

### Local Database Location

Local business data should be stored in a per-user writable app data directory. On Windows, a typical location is:

```text
C:\Users\<user>\AppData\Roaming\LumoraLingo\local\lumoralingo.sqlite
```

The exact path should be injected by Electron into the sidecar environment. The app must not write business databases to the installation directory or `C:\` root.

SQLite WAL companions such as `*.sqlite-wal` and `*.sqlite-shm` are expected when WAL mode is enabled. Backup/export tooling must either checkpoint safely or package the database using a safe online backup path, not copy only the main file while writes are active.

## Why This Is Not A Direct DATABASE_URL Switch

The current backend has PostgreSQL assumptions. The known areas include:

- `from sqlalchemy.dialects.postgresql import insert` in content progress, content analysis, podcast favorite, and user activity services
- partial indexes using `postgresql_where`
- `with_for_update()` and `skip_locked` assumptions in learning and podcast flows
- `date_trunc` and `timezone(...)` in performance aggregation
- a direct `asyncpg` path in AUI input handling
- historical Alembic migrations with `postgresql_using`, PostgreSQL JSONB, and PostgreSQL-specific schema operations

The test setup already forces SQLite for many fast tests, which is useful evidence that some model creation and service paths are portable. It is not proof that product Local-Only is ready, because the fast gate does not cover PostgreSQL-specific production migrations, all runtime query semantics, or full desktop user flows.

## SQLite Compatibility Spike

### Spike Objective

Prove or disprove this hypothesis:

```text
SQLite can be the ordinary Desktop Local-Only primary business database
while the Python service layer stays mostly shared with Cloud/Self-Hosted.
```

The spike succeeds only if compatibility work stays concentrated in DB helpers, repositories, schema baselines, and a small number of query adapters. It fails if Local-Only requires broad forks in review/content/podcast/dictionary/learning service logic.

Because the product has not shipped to customers yet, the spike does not need to preserve data from the Electron `localStore` prototype. Prototype tables and deprecated local IPC paths may be discarded once the Python-side SQLite path owns the same product concepts.

### Required Compatibility Layer

Create or define the following backend-side seams before migrating feature work:

| Seam | Purpose |
| --- | --- |
| `db/capabilities` | Central dialect capability object: dialect, JSONB, partial index, upsert, `FOR UPDATE`, strict tables, advisory lock support |
| `db/types` | Portable SQLAlchemy types such as `AppUUID`, `AppJSON`, `AppDateTime`, `AppEnum`, `AppBoolean` |
| `db/upsert` | Dialect-specific insert/upsert helpers for PostgreSQL and SQLite |
| `db/indexes` | Partial index helpers mapping `postgresql_where` and `sqlite_where` |
| Repository/query adapters | Hide dialect-specific SQL behind domain methods |
| SQLite engine pragmas | `foreign_keys=ON`, `journal_mode=WAL`, `busy_timeout`, short transaction discipline |
| Local migration baseline | New local installs create a SQLite baseline schema and stamp the current revision; future migrations support both dialects |

Service code should not scatter checks such as `if engine.name == "sqlite"`. Dialect differences should sit behind the compatibility layer or repository methods.

### SQLite Baseline Schema Strategy

Do not try to replay every historical PostgreSQL Alembic migration against SQLite.

Recommended strategy:

1. Keep the existing Alembic history for PostgreSQL Cloud/Self-Hosted.
2. Create a SQLite local baseline schema for new Local-Only profiles that covers the existing product function set targeted by desktop Local-Only.
3. Stamp the local database to the current application schema marker.
4. Require future migrations after the baseline point to handle PostgreSQL and SQLite explicitly.
5. Prefer schema and repository contracts that preserve business semantics over byte-for-byte SQL identity.

SQLite storage should use strict validation. Where SQLite `STRICT` tables are practical, use them. Otherwise enforce types through SQLAlchemy and Pydantic before persistence.

### Core Services To Validate Under SQLite

The first spike gate is reading progress/content cursor plus Sentence Study and sentence review, because it exercises local content, progress writes, learning records, review scheduling, and provider-gated AI behavior without starting with the entire product surface. The full Local-Only plan still needs to validate the broader existing function set before any full offline parity claim.

The spike should run targeted tests against SQLite for service-level behavior, not just table creation. Verification should be layered and contract-first: keep API/service method signatures stable, then run the same behavior cases against PostgreSQL-backed and SQLite-backed repositories where practical. Passing those decoupled service/API contracts is stronger evidence than immediately relying on a fully assembled desktop E2E flow, because the PostgreSQL product behavior is already the reference implementation and the local work is primarily changing the persistence backend.

The implementation plan owns the detailed automated verification matrix. This design owns the principle: lower layers must prove DB-helper, repository, and service/API parity before desktop E2E is treated as assembly evidence.

- app startup/readiness with local DB path injection
- local profile bootstrap and account binding state
- content source/library metadata and local resource opening
- reading progress and content progress cursors
- Sentence Study progress, learning records, and provider-gated AI paths
- sentence review SM-2 scheduling and completion
- vocabulary logs, proficiency, unfamiliar/weak-point read models
- content review queue generation and completion for reading
- podcast feed metadata, episode progress, favorites, playlists, and OPML import/export
- dictionary artifact registry and lookup against normalized runtime DB artifacts
- processing job tables for OCR/transcription/AI artifacts without bundled providers
- export/backup and future merge preview counts

The spike must record which tests reuse existing backend service tests, which need new local-db fixtures, which should be dual-backend parity tests, and which current web/Electron adapters are only temporary evidence.

### SQLite Acceptance Criteria

Continue with SQLite for ordinary Local-Only if:

- PostgreSQL-specific usage can be contained in `db/types`, `db/upsert`, `db/indexes`, repository/query helpers, and a local baseline schema.
- JSON/JSONB is mostly payload storage or can be modeled with generated columns/read models.
- partial indexes and upserts are handled by dialect helpers.
- core service tests pass under SQLite without broad business-service forks.
- write concurrency can be handled with WAL, short transactions, a local job discipline, and predictable retry behavior.

If these criteria fail, do not silently switch to managed local PostgreSQL. Record the blocker and either redesign the compatibility layer, narrow the current implementation slice, or request a new architecture decision. The current product direction remains Local-Only without a user-installed database service.

Known blocker patterns to watch:

- compatibility changes spreading broadly into content/review/podcast/dictionary/learning business services
- core behavior depending on PostgreSQL JSONB containment/update, GIN/GiST/trigram/full-text semantics, advisory locks, or `FOR UPDATE SKIP LOCKED`
- migration and schema drift becoming hard to reason about in dual dialects
- sync/import from local to cloud requiring significant data cleanup because SQLite semantics allowed invalid local state

## Domain Adapter And Mobile Contract

The renderer and shared hooks should depend on domain adapters and capability state, not on raw `authFetch`, page-level desktop IPC calls, or direct SQLite access.

Domain adapters should expose the same product concepts across remote and local sources:

- content catalog, unit, bundle, and asset resolver
- progress cursor and activity event
- Sentence Study record and provider-gated explanation artifact
- review item, review log, and scheduling state
- vocabulary state and unfamiliar read model
- dictionary source and lookup result
- podcast feed, episode, progress, favorites, playlists, and OPML mutation
- processing job and artifact
- backup/export and future sync/merge state

Mobile compatibility matters now. Contracts should use opaque IDs, opaque asset references, JSON-safe payloads, platform-owned provider secrets, and no Electron IPC types in shared hook signatures. Desktop may implement the local side through a Python sidecar and Electron-managed paths; mobile can later implement the same contracts through a native local database/storage provider.

### Local Feature Scope Matrix

| Product Area | Local-Only Target | Required Contract Before Claiming Support |
| --- | --- | --- |
| First-run/profile | Local profile, unified `/nav`, later Cloud binding/import state | Runtime mode, local profile identity, route guard behavior |
| Reading/content library | Local imported content, catalog/unit/bundle/asset access, progress | Content protocol, opaque asset refs, progress cursor repository |
| Sentence Study | Local sentence progress and review linkage | Sentence record APIs, provider-gated explanation artifacts |
| Review/vocabulary | SM-2, review logs, proficiency, unfamiliar/weak-point read models | Append-only learning events plus derived read models |
| Podcast playback | Feed metadata where available, downloaded/local playback, progress | Episode identity, progress cursor, asset resolver |
| Podcast mutations | Favorites, playlists, OPML import/export | Versioned user-authored records and OPML mutation class |
| Dictionary | User-selected normalized runtime DB artifacts | Artifact manifest, source summary, lookup result payload |
| AI/voice/OCR/transcription | Setup-required until user configures provider and route adapter exists | Provider config, job/artifact persistence, privacy state |
| Backup/export | Default local backup without media bodies | Export format, media exclusion, safe SQLite backup path |
| Future Cloud import/merge | Explicit preview before upload | Mutation classes, dedupe, conflict policy, media/body policy |

The matrix is a scope contract, not a promise that every cell ships in the first slice. A route can ship only when its local read behavior, local mutation behavior, capability state, provider behavior, and tests match the contract.

## Provider Settings And Processing

AI, voice, OCR, transcription, and realtime captions are provider-gated. They are available only after the user configures a supported local or remote provider, and configuration alone does not mean the product route is fully local.

Provider settings should keep the same domain/mode/config shape across desktop and mobile:

```ts
type ProviderDomain =
  | "ai"
  | "voice"
  | "ocr"
  | "transcription"
  | "realtime_caption";

type ProviderMode = "disabled" | "local" | "remote";

type ProviderConfig = {
  mode: ProviderMode;
  provider?: string;
  endpointUrl?: string;
  configured: boolean;
};
```

`mode: "local"` means the provider endpoint is expected to run on this device or local network. `mode: "remote"` means the user intentionally configured an external provider; the feature may be usable in Local-Only mode, but it is not networkless and selected content may leave the device when invoked.

Pages should never call provider endpoints directly. Provider adapters own request shaping, cancellation, timeout/error mapping, artifact persistence, and privacy state.

## Dictionary Runtime Decision

The official desktop installer should not bundle dictionary data.

Local dictionary support should use a user-selected dictionary directory and an explicit import/validation flow. Runtime lookup should load only normalized LumoraLingo dictionary runtime DB artifacts. Raw MDX/MDD or other source formats may be supported by an import job that converts them into the normalized runtime DB, but raw MDX directories should not be scanned or parsed during lookup requests.

Recommended behavior:

- User selects one or more dictionary directories in Settings.
- The app scans for supported normalized runtime DB artifacts and reports unsupported files clearly.
- A valid local source exposes source ID, display name, format, capabilities, status, entry count, artifact version, and license.
- Renderer-visible summaries do not include raw local artifact paths.
- If MDX/MDD conversion is supported later, it is an explicit job with progress and diagnostics.

## Offline Mutation And Merge Classes

Every local mutation should have a registered class before it reaches an outbox or future merge flow.

| Mutation Class | Examples | Merge Rule |
| --- | --- | --- |
| Append-only event | learning actions, review completions, lookup logs, activity events | Deduplicate by `client_mutation_id` and event identity; server derives current state |
| Current-position state | reading cursor, audiobook progress, podcast progress | Deterministic resolver such as latest meaningful update or furthest progress by content type |
| Versioned user-authored record | annotations, wordbooks, notes, playlists | Version/vector or updated-at comparison; show conflict UI only when both sides changed |
| Metadata-only resource | imported EPUB/PDF/comic, downloaded episode, local transcript existence | Sync metadata and hashes only; never upload file body by default |
| Local-only artifact | media cache, downloaded audio, OCR temp files, generated thumbnails | Never upload; include in export only when the user explicitly chooses |
| Provider job | OCR, transcription, AI generation, voice session | Store job state locally; external upload/process call requires provider-specific consent/config |

Local-Only to Cloud merge must never run automatically. Before the first upload, the app should offer export/backup and show merge counts grouped by mergeable, metadata-only, local-only, optional-upload, and conflict data.

### Backup And Media Archive Clarification

The default local backup should be a portable metadata/business-data export. It should exclude imported file bodies, downloaded podcast/audio files, generated thumbnails, OCR temp files, and media caches by default.

A media archive is not required for the first Local-Only design. If added later, it should be a separate explicit action for users who want to move or preserve imported/downloaded media together with metadata. Keeping it separate reduces backup size, avoids accidental file upload, and makes the default export safer to review.

## Existing Implementation Inventory

The current dirty implementation is useful context, but it is not the final boundary.

### Keep

- first-run runtime mode and explicit `unset` state
- local profile concept and future Cloud binding/import state
- provider settings/capability concepts for AI, voice, OCR, transcription, and realtime captions
- backup/export categories and media-exclusion behavior
- route capability registry idea
- tests and adapters that describe expected local reading/review/vocabulary/podcast behavior

### Adjust

- Local-Only `/nav` must not be replaced by `LocalOnlyHome`.
- `NavDashboard` should not hide unified home collections only because runtime mode is Local-Only.
- Route blocking should accept a valid local profile and render capability states in place.
- Account UI should show Local Profile rather than forcing a cloud-auth mental model.
- Settings should become the primary place for Local/provider/dictionary/backup/future sync configuration.

### Rehome Or Retire

- Electron `localStore` business persistence should not keep expanding as the long-term backend.
- Existing Electron local-store tables for learning, content, podcast, review, dictionary, annotations, and backup are temporary validation/prototype data. They may be discarded because the product has not shipped to customers and there is no migration obligation.
- Deprecated Electron business IPC and local-store code may be removed once equivalent Python-side SQLite service paths exist.
- Business persistence should move to Python sidecar repositories backed by SQLite if the compatibility spike succeeds.
- Electron IPC should remain for platform operations: runtime info, file dialogs, approved file access, process diagnostics, settings snapshot, and sidecar lifecycle.

## Product Interaction Contract

Local-Only is a first-class mode of the same product:

- First-run Local-Only leads to `/nav`, not a separate Local workspace.
- The app shell shows runtime/profile/sync state in a predictable place; details live in Settings.
- Feature entries stay in the unified navigation where possible.
- Unsupported features show one of the standard capability states.
- Mutations that can be local should feel immediate and persist locally.
- User-authored conflicts should be rare and explained only when action is needed.
- Provider-backed features must distinguish disabled, local provider, and remote provider states.
- Upload categories must distinguish learning sync, imported file upload, and provider processing.

## Recommended Rollout

1. Freeze further Electron `localStore` business expansion.
2. Correct the product contract: Local-Only enters `/nav`, account shows Local Profile, Settings carries local/provider/dictionary/backup/future sync configuration, and route guards use capability states.
3. Run the SQLite compatibility spike against the Python sidecar and existing service layer, starting with reading progress/content cursor plus Sentence Study and sentence review.
4. If the spike passes, build the local baseline schema and DB compatibility layer, then migrate local business persistence from Electron prototypes into Python repositories.
5. Expand Local-Only domain coverage across the existing product function set through service-tested slices.
6. If the spike fails, record the blocker and request a new architecture decision instead of defaulting to managed local PostgreSQL.
7. Define sync/merge contracts before upload workers.
8. Add Cloud import/merge execution only after preview/export/conflict contracts are approved.

## First Implementation Defaults

These defaults are intended to remove ambiguity before implementation starts. They can be changed only by updating this design and the implementation plan together.

- Local SQLite schema marker: use a named desktop-local baseline such as `desktop-local-sqlite-v1`, stamped in the local database separately from PostgreSQL Alembic history.
- Migration baseline: new Local-Only installs start from the SQLite baseline schema; historical PostgreSQL migrations are not replayed against SQLite.
- Future migrations: migrations after the baseline must explicitly declare PostgreSQL and SQLite behavior or declare why a change is PostgreSQL-only or local-only.
- SQLite concurrency model: assume one primary foreground writer plus serialized background jobs. Background OCR/transcription/import/provider jobs should use short transactions, predictable retries, and no long write locks.
- Local job pressure: if a feature needs sustained concurrent writes or queue claiming, it must first define repository-level claim semantics and test SQLite behavior under contention.
- Acceptable first-release capability states: provider-backed AI/voice/OCR/transcription/realtime-caption routes may remain `requires_provider_setup` or `not_supported_yet`; network discovery and remote catalog refresh routes may remain `requires_network`; Cloud billing/account/team/admin routes may remain `requires_cloud_or_self_hosted`.
- Not acceptable as a Local-Only parity claim: hiding normal product entries solely because the runtime is Local-Only, showing generic cloud login prompts for local profile users, or silently routing local mutations to remote APIs.
