# Backend Learning-Content Upload Implementation Plan

**Status:** Approved implementation plan; current behavior is maintained in `docs/playbooks/content-upload.md`.

**Goal:** Let any signed-in user upload one EPUB or PDF to a Local/Desktop or Self-host backend, validate and index it asynchronously, and publish it into the existing shared Reading Sources library.

**Architecture:** Add one purpose-built, deep content-upload module behind a small interface. The module owns bounded multipart ingestion, filesystem staging/publication, SHA-256 deduplication, uploader claims, validation, status projection, crash recovery, indexing handoff, and admin removal. Reuse the existing local-book scanner, Reading index coordinator, EPUB worker, PDF runtime, and authenticated content endpoints. Do not introduce a generic file vault, S3 abstraction, new reader protocol, or client UI.

**Tech stack:** FastAPI, SQLAlchemy 2.0 async, Alembic, local SQLite schema migrations, PostgreSQL, `pathlib`, existing process isolation/indexing modules, pytest, and generated OpenAPI TypeScript declarations.

---

## 1. Locked Product Decisions

1. This is a **learning-content import**, not a generic arbitrary-file upload feature.
2. V1 accepts only EPUB and PDF.
3. Every signed-in account, including the trusted Desktop Local profile, may upload.
4. A ready upload is shared with all authenticated users through the existing `builtin:reading:local` source.
5. Store bytes on the existing durable `CONTENT_ROOT` filesystem. V1 has no S3/object-storage adapter.
6. Use one-shot `multipart/form-data`; interrupted transfers restart from byte zero.
7. Default maximum file size is configurable and set to 256 MiB.
8. Processing is asynchronous. The accepted response contains an upload ID, and the uploader can poll it or list their own import history.
9. Exact SHA-256 duplicates share one canonical asset. Every uploader gets a separate claim on that asset.
10. Different bytes always create a separate item, even when title or embedded identifiers match.
11. V1 has no byte/count quota ledger. It does have minimal host guards: one active transfer per user, two active transfers per App process, ten starts per user per hour, and a 2 GiB free-disk reserve by default.
12. Publish automatically after validation and indexing; there is no moderation queue.
13. Do not require antivirus. Quarantine first, inspect with bounded existing EPUB/PDF machinery, and reject unsupported, corrupt, encrypted, password-protected, DRM-protected, empty, mismatched, or unsafe files.
14. Display a bounded document title. Keep the original filename private to the uploader/admin; use a sanitized filename stem only when document metadata has no usable title.
15. Do not add an original-file download route. The existing PDF reader still receives authenticated original PDF bytes through Range requests, so this is not a DRM boundary.
16. Only admins (and the trusted Local-only profile) may remove a shared upload. User learning records are retained.
17. Uploaded bytes require coordinated host filesystem and database backups. Existing SQL and Desktop recovery archives do not gain media payloads in V1.
18. Backend only: no Web, Mobile, Desktop UI, or client workflow in this plan.

---

## 2. Current-State Findings

The implementation should build on these existing facts rather than create parallel systems:

- FastAPI and `python-multipart` are already installed and used for avatars, wordbooks, OPML, podcast transcription, and podcast review clips.
- `CONTENT_ROOT` and `app/services/content/core/resource_paths.py` already own library, cache, download, and staging paths.
- `CONTENT_ROOT/library/books` is recursively scanned into `builtin:reading:local`.
- EPUB/PDF shelf metadata and unit indexing already flow through:
  - `app/services/content/reading/local_book_library.py`
  - `app/services/content/source_item_refresh.py`
  - `app/services/content/reading/reading_content_indexer.py`
  - `app/services/content/index/content_index_service.py`
- EPUB indexing already has archive-entry, expanded-size, compression-ratio, encryption, path, worker RSS, and process-isolation controls.
- PDF work already uses immutable source snapshots, bounded serialized PDFium access, page-count/output limits, exact revisions, and authenticated Range delivery.
- Content index scans are coalesced by `ContentIndexCoordinator`, persisted through `content_index_states`, and retriggered at startup/periodically.
- Existing scanner-managed local files are shared across authenticated users. Per-account privacy is not part of V1.
- `source_items.checksum` and local-book `detail_json.source_checksum` already use SHA-256 identities.
- The Gateway already permits bodies up to 600 MiB, which is above the proposed 256 MiB application limit.
- `get_current_user_id` already supports both normal accounts and Desktop Local-only profile IDs.
- Desktop Local-only schema evolution has its own immutable revision ledger in `app/db/local_schema.py`; Alembic alone is insufficient.
- Existing database backups do not include `CONTENT_ROOT`.

The existing `/api/content/plain-text/import` remains separate. It imports JSON text into account-owned database rows and does not provide the file lifecycle needed here.

---

## 3. Module Design

### 3.1 External seam

Create a content-upload module under `app/services/content/upload/`. Routers and tests should use the same small interface:

```python
class ContentUploadModule:
    async def accept(...): ...
    async def get(...): ...
    async def list_for_user(...): ...
    async def remove_as_admin(...): ...
    async def resume_pending(...): ...
```

The exact Python signatures may use typed request/result dataclasses, but callers must not coordinate storage, hashes, database status, validators, index scans, or cleanup themselves.

The interface guarantees:

- no database session remains checked out while receiving bytes, performing file I/O, waiting for worker admission, validating, or indexing;
- an accepted upload has a durable claim and status before `202` is returned;
- an exact duplicate converges on one canonical asset under concurrent requests;
- returned errors use stable codes and never expose paths, parser exceptions, document content, or provider/runtime details;
- cancellation and exceptions remove unowned partial files;
- a process restart can resume or reconcile every nonterminal accepted upload.

### 3.2 Internal modules

Use a small package, not a set of router helpers:

```text
app/services/content/upload/
├── __init__.py          # exports only the external module/interface
├── module.py            # lifecycle orchestration and database phases
├── store.py             # concrete managed-filesystem operations
└── validation.py        # worker-safe EPUB/PDF validation and metadata extraction
```

Guidelines:

- A later product decision introduced the focused `ContentUploadStore` seam, modeled after the EPUB artifact store. `FilesystemContentUploadStore`, configured with `ContentResourcePaths`, remains the only production adapter in this implementation; OSS/S3 adapters are future work.
- The seam retains an explicit local staging/materialization path because bounded validators and the current Reading scanner operate on local files. A future remote adapter must own that materialization and preserve the same publication/recovery invariants rather than leaking provider logic into `ContentUploadModule`.
- Temporary-directory tests use the filesystem adapter with a different root.
- EPUB and PDF validators may share a private typed `ValidatedUpload` result, but validator details stay internal to the upload module.
- Inject a session factory, clock, admission controller, task scheduler, and index trigger where deterministic tests need them. Do not expose these through HTTP.
- `app/services/*` must not import router modules.

### 3.3 Public versus internal states

Persist enough state for recovery, but expose only the product states clients need.

Public states:

```text
queued -> validating -> indexing -> ready
                      \-> failed
ready|failed -> removed
```

Internal states may additionally include `publishing` and `removing` for crash recovery. HTTP responses project them to `validating` and `removed` respectively.

Terminal invariants:

- `ready`: final bytes exist; the mapped `SourceItem` checksum matches the asset SHA-256; `detail_json.index_status == "indexed"`; required active units exist; EPUB has an active artifact key; PDF has an indexed exact revision.
- `failed`: a stable safe error code and retryability flag exist; no failed document remains globally readable.
- `removed`: the asset hash remains tombstoned, final bytes are absent, and the source item is inactive. A normal user cannot immediately re-upload the same removed hash.

---

## 4. Persistence Model

Add two tables rather than attaching uploader fields to `source_items`.

### 4.1 `content_upload_assets`

One row per canonical byte identity:

- `id`: UUID string primary key.
- `sha256`: 64-character lowercase digest, unique.
- `format`: `epub|pdf`.
- `media_type`: backend-owned canonical MIME type.
- `size_bytes`: positive `BigInteger`.
- `status`: internal state with a check constraint.
- `storage_rel_path`: nullable backend-owned path relative to `CONTENT_ROOT`; never an absolute path.
- `public_title`: nullable bounded normalized title.
- `source_item_id`: nullable FK to `source_items.id`, `ON DELETE SET NULL`.
- `error_code`: nullable stable code.
- `error_retryable`: non-null boolean.
- `processing_started_at`, `created_at`, `updated_at`: `AppDateTime` instants.
- Optional validator/index schema version fields if needed to decide whether a failed hash is eligible for revalidation after a release.

Indexes:

- unique SHA-256;
- status + updated time for startup recovery;
- source item ID.

### 4.2 `content_upload_claims`

One row per uploader/canonical asset relationship:

- `id`: UUID string primary key; this is the public `upload_id`.
- `asset_id`: FK to `content_upload_assets`, not nullable.
- `user_id`: text, supporting numeric account IDs and `local:<profile>` IDs.
- `original_filename`: bounded basename only; never a client-supplied path.
- `created_at`, `updated_at`: `AppDateTime`.
- unique `(user_id, asset_id)`.
- index `(user_id, created_at)` for cursor history.

A second upload of the same bytes by the same account returns the existing claim. A second account creates another claim without another physical copy.

### 4.3 Migration requirements

- Add ORM models under `app/models/content/content_upload_orm.py` and export them from `app/models/orm/__init__.py`.
- Add an additive Alembic migration from the implementation-time head. Downgrade drops claims before assets.
- Add Local SQLite revision 7, `content-upload-assets-v1`, to `LOCAL_SCHEMA_REVISIONS`; explicitly create both new tables with `checkfirst=True`.
- Add migration tests for fresh creation, upgrade, reopen/idempotence, immutable ledger order, foreign keys, uniqueness, and downgrade/upgrade mechanics.
- The production continuity invariant is that all pre-existing content, source items, units, progress, notes, and users are unchanged; the two new tables start empty.

---

## 5. Filesystem Contract

Extend `ContentResourcePaths` with owned locations:

```text
CONTENT_ROOT/
├── library/books/managed-uploads/
│   └── <sha256[0:2]>/<sha256>/
│       ├── content.epub | content.pdf
│       └── metadata.opf
└── staging/content-uploads/
    ├── incoming/
    ├── work/
    └── removed/
```

Rules:

1. Never use the client filename in a filesystem path.
2. Stage and publish on the same filesystem so directory rename is atomic.
3. Open newly owned files/directories without following an attacker-controlled path; validate every resolved child remains under its owned root.
4. Stream in fixed-size chunks while counting bytes and computing SHA-256.
5. Reject zero bytes and stop immediately after the configured maximum is crossed.
6. Check free space before acceptance and again before publication. Preserve at least `CONTENT_UPLOAD_MIN_FREE_BYTES`; when request size is unknown, reserve for the full configured maximum.
7. Publish a complete temporary directory by atomic rename. The scanner must never observe a partial final directory.
8. Concurrent publication of the same hash uses create-if-absent semantics; the losing request attaches a claim to the winner and removes its staging file.
9. `.part`/work files older than the configured stale interval are removed only when no active database row owns them.
10. A `metadata.opf` sidecar is backend-generated, XML-escaped, and contains the bounded public title plus a deterministic upload identifier derived from SHA-256. It lets the existing local-book scanner use a stable, non-filename title and identity for EPUB and PDF.
11. Never write uploader IDs or original filenames into the shared library directory or `SourceItem.detail_json`.

`storage_rel_path` is an opaque implementation detail. HTTP responses, logs, diagnostics, and OpenAPI schemas must not expose it.

---

## 6. Ingestion and Processing Lifecycle

### 6.1 Request admission

Before accepting a transfer:

- require `CONTENT_UPLOADS_ENABLED`;
- authenticate through `get_current_user_id`;
- acquire process-local admission: one active transfer for the user and two globally by default, with no unbounded wait queue;
- apply a process-local rolling limit of ten starts per user per hour and return `Retry-After` on `429`;
- reject a declared `Content-Length` above the route allowance before copying;
- verify the content volume has the configured free-space reserve.

These are minimal single-host guards, not durable quota accounting. Document that limits are per App process and must be revisited before adding replicas.

### 6.2 Receive and hash

- Accept exactly one multipart field named `file`.
- Bound filename and content-type metadata, but treat both as untrusted hints.
- Read `UploadFile` in chunks into the owned incoming directory while hashing.
- Close `UploadFile` and delete the incoming file on disconnect, cancellation, size failure, disk failure, or any preaccept exception.
- Do not open a database session until byte transfer and hashing have finished.

### 6.3 Deduplicate and claim

In one short transaction:

1. Insert or load `content_upload_assets` by SHA-256.
2. Insert or load `(user_id, asset_id)` in `content_upload_claims`.
3. If the asset is already `ready`, discard the new staged copy and return the existing ready result.
4. If another worker is processing it, discard the duplicate copy and return the shared current status.
5. If it is `failed`, an explicit re-upload may replace the missing staged bytes and start a new attempt when policy allows.
6. If it is `removed`, discard bytes and return the stable admin-removed result; do not resurrect it.
7. On the exact unique-key race, roll back and load the committed winner. Propagate unrelated integrity/database errors.

Return `202 Accepted` only after the durable asset/claim transaction commits and background processing is scheduled. A ready duplicate may return `200 OK`.

### 6.4 Validate in quarantine

Validation runs outside any database session in a fresh bounded worker process.

Common checks:

- extension allowlist and canonical MIME mapping;
- magic/signature agreement with the selected format;
- non-empty and exact staged size;
- no absolute/traversal/symlink-derived publication paths;
- normalized title length/control-character rules.

EPUB checks:

- ZIP/EPUB signature and required package structure;
- existing package-reader archive entry, expanded-byte, ratio, duplicate path, encryption, and path protections;
- readable OPF/spine with at least one usable content document;
- reject encrypted/DRM indicators supported by the existing parser contract;
- extract the OPF document title.

PDF checks:

- `%PDF-` signature;
- bounded open through the existing PDF runtime/process-isolation path;
- reject encrypted/password-required documents;
- enforce existing page-count and finite-geometry rules;
- require at least one readable page;
- extract bounded metadata title when present.

Fallback title order:

1. normalized document metadata title;
2. sanitized original filename stem;
3. `Untitled document`.

Do not trust antivirus-like claims: a successful result means “accepted by bounded format validation,” not “malware-free.”

### 6.5 Publish and index

After validation:

1. Generate `metadata.opf` in the work directory.
2. Atomically publish the complete hash directory under `managed-uploads`.
3. In a short transaction, move the asset to `indexing` and save its public title/storage key.
4. Trigger `refresh_content_index(scope="reading", wait=True, reason="content_upload")` without holding a database session.
5. Reopen a short session and locate the managed `SourceItem` by deterministic managed-upload identity plus checksum.
6. Verify the ready invariant for EPUB/PDF.
7. In one transaction, set `source_item_id`, mark the asset `ready`, and activate the source item for normal shared queries.

### 6.6 Keep processing items unpublished

The scanner currently marks every discovered local book `active`, while the Reading indexer only processes active items. Adjust this deliberately for managed uploads:

- detect the canonical managed-upload relative path and attach only non-sensitive provenance (`ingest_origin=user_upload`, asset SHA identity) to prepared metadata;
- new managed-upload source items start with `status="processing"`;
- the Reading indexer includes `processing` managed-upload items in its private indexing selection;
- ordinary catalog/source-summary/local-library/bundle/asset paths continue to require `status="active"`;
- after the ready invariant succeeds, the upload module changes the mapped item to `active` in the same short publication transaction;
- failed managed uploads become `failed`/inaccessible rather than appearing as broken shared books;
- unchanged ready managed uploads remain active during later periodic scans.

Do not change visibility semantics for operator-managed files elsewhere under `library/books`.

### 6.7 Failure and restart recovery

- Map validation/index failures to stable codes and safe retryability; preserve raw exception class/details only in structured backend diagnostics.
- Remove or quarantine bytes so a terminal failed file is not globally readable.
- A user retries by uploading the file again. No separate retry route is required in V1.
- Register a lifespan recovery task that:
  - removes unowned stale partials;
  - reconciles assets left in `queued|validating|publishing|indexing|removing`;
  - recognizes a source item already indexed before a crash and completes publication without rebuilding;
  - reschedules safe work once, with a stale-processing lease rather than duplicate workers;
  - marks irrecoverable missing staged/final files failed with a stable storage code.
- Existing startup/periodic Reading scans remain a backstop, not the sole status mechanism.
- Shutdown cancels and drains owned tasks; durable rows remain recoverable on next start.

---

## 7. HTTP Contract

Create `app/api/routers/content_interfaces/content_uploads.py` and include it from the composition-only `content.py`.

### 7.1 Create/import

```http
POST /api/content/uploads
Content-Type: multipart/form-data
file=<one EPUB or PDF>
```

Response fields:

- `upload_id` (claim ID)
- `asset_id`
- `status`
- `reused`
- `format`
- `size_bytes`
- `title` when safely known
- `item_id` and `source_item_id` only when ready
- `error: { code, retryable } | null`
- `created_at`, `updated_at`

Do not return hash, paths, uploader identity, parser details, or raw exceptions.

### 7.2 Read status

```http
GET /api/content/uploads/{upload_id}
```

- The claimant may read it.
- An admin may inspect it.
- Other users receive `404`, not an ownership oracle.

### 7.3 List own history

```http
GET /api/content/uploads?limit=<bounded>&cursor=<opaque>
```

- Lists only the caller's claims, newest first.
- Use stable cursor pagination, not an unbounded offset/full list.
- The owner may receive their bounded original filename; it is not included in shared content responses.
- Admin-wide search is not required in V1.

### 7.4 Admin removal

```http
DELETE /api/content/uploads/assets/{asset_id}
```

- Require an admin account; trust the Desktop Local-only profile as the local operator.
- Operate only on managed upload assets, never arbitrary local library files.
- Move the managed directory out of the scanned root, tombstone the asset/hash, mark the mapped source item inactive, and trigger a Reading index refresh.
- Retain claims and user learning rows for audit/recovery; do not cascade-delete notes, progress, review state, or annotations.
- Make repeated removal idempotent.

### 7.5 Stable error taxonomy

At minimum:

```text
content_upload.disabled
content_upload.empty
content_upload.too_large
content_upload.unsupported_format
content_upload.format_mismatch
content_upload.invalid_epub
content_upload.invalid_pdf
content_upload.protected_file
content_upload.unsafe_archive
content_upload.busy
content_upload.rate_limited
content_upload.insufficient_storage
content_upload.storage_failed
content_upload.index_failed
content_upload.removed_by_admin
content_upload.not_found
```

Use `ApplicationError` (or the existing equivalent stable mapping) with safe messages and `Retry-After` where applicable. Never return `str(exc)` from validation/indexing.

---

## 8. Configuration and Operations

Add validated settings in `app/config.py`:

```text
CONTENT_UPLOADS_ENABLED=true
CONTENT_UPLOAD_MAX_BYTES=268435456
CONTENT_UPLOAD_MAX_ACTIVE_PER_USER=1
CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL=2
CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR=10
CONTENT_UPLOAD_MIN_FREE_BYTES=2147483648
CONTENT_UPLOAD_STALE_PART_SECONDS=86400
```

Requirements:

- reject nonpositive/unsafe combinations at startup;
- keep upload and index resource limits independent;
- document that admission/rate counters are process-local for the supported single-App runtime;
- add values to root `.env.example`, `deploy/self-host/.env.example`, and the environment playbook;
- bump `deploy/self-host/runtime-version` because the installed environment template changes;
- update Self-host config contract tests;
- do not change Gateway's 600 MiB limit unless verification shows multipart overhead can exceed it (it should not for a 256 MiB file);
- document that editing Self-host `.env` requires App recreation, not `docker restart`.

Backup/restore documentation must say:

- final uploads live under `CONTENT_ROOT/library/books/managed-uploads`;
- SQL rows and files must be captured as a coordinated host-level backup;
- `lumora backup` and Desktop Local recovery archives do not include upload bytes in V1;
- restoring only PostgreSQL can leave missing assets, and restoring only files can leave orphaned assets; startup reconciliation fails these closed rather than publishing mismatched content.

---

## 9. Observability and Privacy

Emit structured events for admission, accepted/reused, validation outcome, index outcome, recovery, and admin removal.

Allowed diagnostic fields:

- stable event name and error code;
- format;
- byte-size bucket;
- status transition;
- duration;
- reused boolean;
- request/support ID;
- exception class for unexpected failures.

Never log:

- original filename or public title;
- absolute/relative storage path;
- SHA-256/content fingerprint;
- uploader/user ID;
- document text/metadata body;
- parser exception message when it may contain paths or content;
- request body or authorization data.

Ordinary user validation failures do not need warning/error logs. Unexpected storage/index failures do.

---

## 10. Implementation Milestones

### Milestone 0 — Baseline and fixtures

**Read/verify first:**

- `app/AGENTS.md`
- `docs/playbooks/content-source-subscriptions-v1.md`
- `docs/playbooks/content-protocol-epub.md`
- `docs/playbooks/pdf-runtime.md`
- `docs/playbooks/async-database-session-boundaries.md`
- `docs/playbooks/database-management.md`
- `docs/playbooks/backend-testing.md`
- `docs/playbooks/user-facing-feedback.md`
- `docs/playbooks/environment-configuration.md`
- `docs/playbooks/self-host-release.md`

**Actions:**

1. Run focused existing local-book, EPUB, PDF, index coordinator, auth, and content source tests.
2. Reuse `tests/helpers/epub_fixtures.py`; add only missing encrypted/invalid/title cases.
3. Add a small PDF fixture helper using the existing test dependency/tooling; do not commit large binary fixtures.
4. Record baseline failures before edits.

### Milestone 1 — Schema, configuration, and resource paths

**Files:**

- Create `app/models/content/content_upload_orm.py`
- Create `app/models/content/content_upload_schemas.py`
- Modify `app/models/orm/__init__.py`
- Modify `app/config.py`
- Modify `app/services/content/core/resource_paths.py`
- Create `alembic/versions/<revision>_add_content_upload_assets.py`
- Modify `app/db/local_schema.py`
- Add/update focused ORM, config, resource-path, Alembic, and local-schema tests

**Acceptance:**

- both PostgreSQL/Alembic and Desktop SQLite create the same logical tables/constraints;
- existing rows are untouched;
- all new directories derive from `CONTENT_ROOT`;
- invalid settings fail startup clearly.

### Milestone 2 — Managed filesystem and validation

**Files:**

- Create `app/services/content/upload/__init__.py`
- Create `app/services/content/upload/store.py`
- Create `app/services/content/upload/validation.py`
- Add `tests/test_content_upload_store_unit.py`
- Add `tests/test_content_upload_validation_unit.py`

**Coverage:**

- chunked hash/size accounting;
- traversal and basename handling;
- disk reserve;
- atomic publication and concurrent winner;
- stale partial cleanup without deleting owned work;
- EPUB/PDF magic mismatch, corruption, protection, bounds, and title extraction;
- worker cancellation/timeout/RSS failure mapping;
- generated `metadata.opf` escaping and deterministic identity.

### Milestone 3 — Deep module and upload routes

**Files:**

- Create `app/services/content/upload/module.py`
- Create `app/api/routers/content_interfaces/content_uploads.py`
- Modify `app/api/routers/content_interfaces/content.py`
- Modify `app/api/security/auth_deps.py` only as needed for a reusable admin-or-local dependency
- Add `tests/test_content_upload_service_unit.py`
- Add `tests/test_content_upload_routes_unit.py`

**Coverage:**

- authentication and Local profile support;
- feature flag;
- multipart field count/type;
- 256 MiB counted limit and declared-length preflight;
- per-user/global admission and hourly rate limit;
- cancellation cleanup;
- duplicate same-user and second-user claims;
- unique-hash race handling;
- owner/admin status authorization and non-owner `404`;
- bounded cursor history;
- stable safe HTTP errors.

### Milestone 4 — Asynchronous publication, indexing, and recovery

**Files:**

- Modify `app/services/content/upload/module.py`
- Modify `app/services/content/reading/local_book_library.py`
- Modify `app/services/content/source_item_refresh.py`
- Modify `app/services/content/reading/reading_content_indexer.py`
- Modify `app/services/content/index/content_index_service.py` only if a focused completion/reconciliation hook is needed
- Modify `app/app_factory.py`
- Add `tests/test_content_upload_indexing_unit.py`
- Add `tests/test_content_upload_recovery_unit.py`
- Add `tests/test_content_upload_session_boundary.py`

**Coverage:**

- accepted request returns before full indexing;
- processing items stay out of normal shared reads;
- successful EPUB and PDF become active only after exact ready checks;
- multiple uploads coalesce Reading scans without losing per-asset completion;
- failure of one book does not fail unrelated uploads or backend startup;
- restart at each internal state converges to ready/failed/removed;
- pool-size-one test proves no connection is held during upload reads, worker waits, validation, file publication, or index waits;
- no `AsyncSession` crosses concurrent tasks.

### Milestone 5 — Admin removal and tombstones

**Files:**

- Modify upload module/router/schemas
- Add focused admin removal tests

**Coverage:**

- normal users cannot remove;
- Local profile/admin can remove only managed uploads;
- removal hides the item before deleting bytes;
- claims and learning rows remain;
- same hash cannot be immediately re-uploaded after admin removal;
- repeated removal is idempotent;
- interrupted removal is reconciled at startup.

### Milestone 6 — End-to-end backend integration

**Files:**

- Add `tests/integration/test_content_upload_api.py`
- Add PostgreSQL-specific race coverage if the portable layer cannot prove unique-winner behavior

**Journeys:**

1. User A uploads a valid EPUB → `202` → poll → ready → existing catalog/units/bundle reads succeed for User B.
2. User A uploads a valid PDF → ready → authenticated HEAD/Range document requests succeed for User B with exact revision.
3. User B uploads identical bytes → one asset/two claims/no second copy.
4. Modified edition → separate source item; old progress identity remains unchanged.
5. Invalid/protected/oversized files fail safely and leave no readable bytes.
6. Backend restart after acceptance resumes processing.
7. Admin removal makes catalog/bundle/asset access fail closed while learning rows remain.
8. Local-only SQLite profile completes the same upload/status/read flow.

### Milestone 7 — Generated contracts, docs, and deployment templates

**Files/actions:**

- Run `pnpm turbo gen:types`; commit generated `packages/api/src/schema.d.ts` (and any other generator-owned output).
- Update root `.env.example` and `deploy/self-host/.env.example`.
- Bump `deploy/self-host/runtime-version`.
- Add `docs/playbooks/content-upload.md` with API, lifecycle, recovery, security, and backup operations.
- Update `docs/playbooks/content-source-subscriptions-v1.md`, `docs/playbooks/environment-configuration.md`, and `docs/playbooks/self-host-release.md`.
- Add a concise root `AGENTS.md` ownership/playbook pointer and update `app/AGENTS.md` file ownership entries.
- Update setup/help copy only in a later client task; this backend-only plan does not change UI catalogs.

---

## 11. Verification Gates

Run focused checks during implementation, then the matching full gates once over the final change set.

### Focused backend

```powershell
uv run pytest \
  tests/test_content_upload_store_unit.py \
  tests/test_content_upload_validation_unit.py \
  tests/test_content_upload_service_unit.py \
  tests/test_content_upload_routes_unit.py \
  tests/test_content_upload_indexing_unit.py \
  tests/test_content_upload_recovery_unit.py \
  tests/test_content_upload_session_boundary.py -v

uv run pytest tests/integration/test_content_upload_api.py -m integration -v
```

### Existing regression surfaces

```powershell
uv run pytest \
  tests/test_content_resource_paths_unit.py \
  tests/test_local_book_metadata_service_unit.py \
  tests/test_reading_content_indexer_flow_unit.py \
  tests/test_reading_content_indexer_epub_orchestration_unit.py \
  tests/test_epub_provider_helpers.py \
  tests/test_pdf_provider_unit.py \
  tests/test_content_bundle_router_unit.py \
  tests/test_local_book_library_scanner_unit.py \
  tests/test_source_subscriptions_router_unit.py -v
```

Use actual current test filenames if any listed file has been renamed before implementation.

### Database/session

```powershell
uv run pytest tests/test_database_connection_lifecycle.py tests/integration/test_connection_lifecycle_api.py -v
uv run alembic upgrade head
```

Run the repository migration round-trip gate against a disposable database. For the uniqueness race and PostgreSQL constraints, use only a loopback/CI database whose name contains `test` or `rehearsal`.

### Static/generated/deployment

```powershell
uv run ruff format --check app tests
uv run ruff check app tests
pnpm check:api-types
pnpm --filter @lumoralingo/api typecheck
uv run pytest tests/test_self_host_postgres_observability_config.py tests/test_self_host_runtime_installer.py -v
```

### Final backend gate

```powershell
uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -n auto --maxprocesses=4 --dist=loadfile
```

Before release, rehearse the additive Alembic interval from the observed production revision to the candidate head and verify existing content/source/progress invariants. Do not treat fresh-database tests as production continuity proof.

---

## 12. Definition of Done

V1 is complete only when all of the following are true:

- a valid EPUB and PDF can be uploaded through authenticated multipart requests in Self-host and Desktop Local modes;
- the request is bounded, cancellation-safe, path-safe, and does not hold a database connection during transfer/file/CPU waits;
- accepted work survives restart;
- exact duplicates converge to one file and preserve a claim per uploader;
- pending/failed uploads are not readable through normal content endpoints;
- ready uploads appear in existing Reading Sources and work through existing EPUB/PDF readers without a new read protocol;
- stable status/history responses expose no path, hash, other uploader, or raw exception;
- protected/corrupt/oversized files fail closed;
- admin removal is scoped to managed uploads, tombstones the hash, and retains learning data;
- Alembic and Desktop Local SQLite migrations both pass;
- generated API declarations, environment templates, Runtime version, playbooks, and agent ownership docs are updated;
- focused, integration, session-boundary, migration, self-host contract, and final backend gates pass.

---

## 13. Explicit Non-Goals

- Web/Mobile/Desktop upload UI.
- Drag-and-drop, batch uploads, directory uploads, progress percentages, or resumable chunks/Tus.
- S3, R2, OSS, MinIO, signed URLs, CDN, or multi-App-instance correctness.
- User byte/count quotas or billing.
- Per-user/private content authorization or sharing ACLs. Claims only preserve the data needed for a later design.
- Admin moderation/approval queues, abuse reports, or copyright workflows.
- Antivirus guarantees.
- MOBI/AZW/AZW3, comics, audiobooks, subtitles, covers, or sidecar batch uploads.
- User deletion or claim retraction.
- Replacing an old edition or migrating learning anchors to changed bytes.
- A separate original-file download endpoint.
- Including media bytes in `lumora backup` or Desktop Local recovery archives.
- Refactoring existing avatar, wordbook, OPML, podcast, or clip uploads onto this module.
