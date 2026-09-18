---
name: Managed Learning-Content Uploads
description: Use when changing or operating authenticated EPUB/PDF/MOBI/AZW/AZW3 imports, upload validation, managed publication, recovery, deduplication, or admin removal.
---

# Managed Learning-Content Uploads

## Contract

The upload API imports learning content into the shared Reading library. It is
not a generic file store and does not provide an original-file download API.

- Current accepted formats: EPUB, PDF, and DRM-free MOBI/AZW/AZW3.
- Any authenticated account, including the trusted Desktop Local profile, may
  upload.
- Ready content is shared through `builtin:reading:local` with all authenticated
  users.
- Exact SHA-256 duplicates share one canonical asset. Each uploader has a
  private claim and private sanitized original filename.
- Different bytes create different assets, even if metadata or titles match.
- Only an admin or the trusted Desktop Local profile may remove an asset.
- The supported runtime is one App process. Admission and rate counters are
  process-local and are not a multi-replica quota system.

The owning implementation is `app/services/content/upload/`. Routes must call
`ContentUploadModule`; they must not coordinate storage, database states,
validation, indexing, or cleanup themselves.

## HTTP API

All routes require normal bearer authentication or the existing trusted
Desktop Local profile header.

### Import

```http
POST /api/content/uploads
Content-Type: multipart/form-data

file=<one file>
```

The form must contain exactly one `file` part. The response is normally `202`
and includes the claim `upload_id`, canonical `asset_id`, status, format, byte
size, timestamps, and safe error metadata. An already-ready duplicate may
return `200` with `reused=true`.

The API never returns the content hash, storage path, uploader ID, parser
exception, or document body. `item_id` and `source_item_id` appear only after
the asset is ready.

### Poll and history

```http
GET /api/content/uploads/{upload_id}
GET /api/content/uploads?limit=20&cursor=<opaque>
```

A claimant can read their claim. An admin may inspect a claim by ID. A different
normal user receives `404`. History is newest-first, cursor-paginated, and only
contains the caller's claims.

### Remove

```http
DELETE /api/content/uploads/assets/{asset_id}
```

Removal is admin/local-operator only and idempotent. It moves bytes out of the
scanned tree, marks the source item inactive, refreshes the Reading index, then
tombstones the asset. Claims and learning records remain. The same byte hash
cannot be re-uploaded to bypass the tombstone.

## Lifecycle and Visibility

Public states are:

```text
queued -> validating -> indexing -> ready
                      \-> failed
ready|failed -> removed
```

`publishing` and `removing` are internal crash-recovery states. Responses map
them to `validating` and `removed` respectively.

Managed files are recognized only at the canonical managed-upload path. A newly
scanned managed item starts as `processing`; the Reading indexer can privately
index that state only when canonical upload provenance is present. Normal
catalog, source-library, unit, bundle, and asset reads continue to require an
`active` item.

The module activates a source item only after all ready checks pass:

- source checksum and managed identity match the asset;
- index status is `indexed` and at least one active unit exists;
- EPUB and converted MOBI/AZW/AZW3 have an active parsed EPUB artifact;
- PDF has the exact indexed source revision.

A failed item is marked failed and its published bytes are removed from the
shared tree. A retry is an explicit re-upload of the same file; there is no
separate retry endpoint.

## Storage and Persistence

Owned filesystem layout:

```text
CONTENT_ROOT/
├── library/books/managed-uploads/
│   └── <digest-prefix>/<digest>/
│       ├── content.epub | content.pdf | content.mobi | content.azw | content.azw3
│       └── metadata.opf
└── staging/content-uploads/
    ├── incoming/
    ├── work/
    └── removed/
```

Client filenames are never used as filesystem paths. `metadata.opf` is generated
by the backend and contains the bounded public title plus deterministic managed
identity. Do not put uploader IDs or original filenames into the shared tree or
`SourceItem.detail_json`.

Persistence is split deliberately:

- `content_upload_assets` owns canonical byte identity and lifecycle state;
- `content_upload_claims` owns private uploader attribution and filename;
- `source_items` / `source_item_units` remain the shared Reading index.

`ContentUploadModule` depends on the `ContentUploadStore` interface in
`app/services/content/upload/store.py`. The only production adapter today is
`FilesystemContentUploadStore`, selected by `get_default_content_upload_store`.
The interface deliberately includes a local staging/materialization path because
bounded validators and the current Reading scanner consume local files. A future
OSS/S3 adapter must own that local materialization plus durable object lifecycle
behind the same interface; do not add provider branches to the module or claim
that remote publication works before scanner/indexing integration is complete.

Do not directly rename managed directories or edit these rows during normal
operation. Use the upload module so filesystem and database transitions remain
recoverable.

## Client Upload Experience

Client uploads use the shared `ContentUploadQueue` from
`packages/shared/src/utils/contentUploadQueue.ts`. The queue is in-memory,
account-scoped, and intentionally processes one file at a time to match the
default per-user backend admission limit. Account/backend changes abort and
retire the old queue. Filename filtering is only an early UX check; backend
signature, structure, protection, and size validation remain authoritative.

Web and the Desktop renderer own the global experience in
`apps/web/src/features/content-upload/ContentUploadExperience.tsx`:

- a file drag anywhere over the authenticated app shows the Orbit drop target,
  with one icon badge for every supported format;
- releasing supported files starts upload immediately, without a confirmation
  dialog;
- the Sources header provides the keyboard-accessible file-picker fallback;
- one compact bottom-corner status names the current file and represents queue
  position without claiming byte-level progress; settled failures expose retry
  or replacement actions;
- unsupported selections use a neutral upload notice rather than the generic
  warning toast;
- multiple selected files remain sequential even though the UI presents one
  current file at a time;
- Web/Desktop queue-owned uploads suppress per-file library invalidation; when
  a successful batch drains, a scoped completion signal refreshes only the
  Home Reading Sources summary and the mounted Source Library read model,
  without invalidating broader desktop navigation, reader, or player caches.
- The backend retires each claimant's content/source-summary cache after the
  indexed item is active and before upload status becomes `ready`. Keep that
  ordering so the client's completion refresh cannot race a stale pre-activation
  source count.

Mobile owns its queue provider, global progress bubble, and tab indicator under
`apps/mobile/src/features/content-upload/`. The Sources header opens the native
multi-document picker. Upload progress and recovery actions stay in a persistent
bottom-corner bubble above current tab/player chrome instead of inserting a
loading card into the Sources header. The bubble mirrors Desktop with a queue
position ring during work and neutral terminal icons. The Sources tab remains visually stable
while work is active and shows an attention mark only for unresolved failures.
Queue-owned uploads suppress per-file cache invalidation; after a
successful batch drains, only the mounted source shelf pages refresh, preserving
the source header, category controls, and admitted covers during the request. Do
not turn each polling update into a toast. The clients currently expose backend
lifecycle progress rather than byte-level transfer percentage.

Use the Storybook groups `Patterns/Web/Content Upload` and
`Patterns/Mobile/Content Upload` to review every upload presentation state:
pre-drop guidance, picker actions, compact current-file progress, multi-file
processing, completion, partial success, retryable and replacement failures,
neutral unsupported selection, and Mobile Sources-tab indicators. Stories must
render the production presentation components rather than copied markup.

## Validation and Security

Reception streams fixed-size chunks, counts the configured limit, computes the
digest, and does not hold a database session. Validation runs outside database
sessions in a fresh process with timeout and RSS bounds.

The backend treats extension and client MIME as untrusted. It verifies format
signatures and rejects empty, mismatched, corrupt, encrypted/password-protected,
DRM-indicated, or structurally unsafe files. EPUB uses the existing archive and
package bounds. PDF uses bounded PDFium opening, page-count, and finite-geometry
checks. MOBI/AZW/AZW3 validation checks the Palm database record table,
PalmDOC and MOBI headers, text bounds, supported encoding, and DRM/encryption
flag before the existing bounded Calibre-to-EPUB indexing path runs. AZW3 also
requires a KF8-era MOBI header. MOBI/AZW/AZW3 imports require a working
`ebook-convert` runtime (configured with
`EBOOK_CONVERT_BINARY` or on
`PATH`); otherwise admission fails retryably before bytes are received.

This means “accepted by bounded format validation,” not “antivirus certified.”
Do not weaken archive/PDF limits or add a format without a specific validator,
indexing proof, fail-closed tests, and real-backend E2E coverage.

## Configuration

Defaults:

```env
CONTENT_UPLOADS_ENABLED=true
CONTENT_UPLOAD_MAX_BYTES=268435456
CONTENT_UPLOAD_MAX_ACTIVE_PER_USER=1
CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL=2
CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR=10
CONTENT_UPLOAD_MIN_FREE_BYTES=2147483648
CONTENT_UPLOAD_STALE_PART_SECONDS=86400
```

The byte limit is enforced while copying even when `Content-Length` is absent.
The free-space reserve applies before reception and before publication. Admission
has no unbounded wait queue; overload and hourly starts return `429` with
`Retry-After`.

For Self-host, edit `/opt/lumoralingo/shared/.env`, then recreate App:

```bash
sudo lumora compose up -d --no-build --no-deps --force-recreate app
sudo lumora status
```

`docker restart` does not reload environment values.

## Restart Recovery

On backend startup, after database readiness:

1. unowned stale incoming/work paths are removed;
2. `queued`, `validating`, `publishing`, `indexing`, and `removing` assets are
   reconciled independently;
3. staged/final byte size and digest are rechecked;
4. an already-indexed source item can complete without rebuilding;
5. recoverable work is rescheduled, while missing or mismatched storage fails
   closed with a stable storage error.

One malformed asset must not block backend startup or another asset's recovery.
Shutdown cancels and drains process-owned tasks; durable states are resumed on
the next start.

Operational guidance:

- Poll the claim first; do not infer status from filesystem presence.
- If processing was interrupted, restart/recreate App and poll again.
- For a retryable terminal failure, re-upload the original file.
- For repeated storage failures, check free space and permissions under
  `CONTENT_ROOT` without logging paths or filenames into user-facing responses.
- Never make a failed/processing `SourceItem` active manually.

## Privacy and Logging

Safe diagnostics may include a stable event/error code, format, coarse byte-size
bucket, transition, duration, reuse flag, request ID, and unexpected exception
class.

Never log or expose:

- original filename or public title;
- digest/content fingerprint;
- uploader ID;
- relative or absolute storage path;
- parser exception messages that may contain paths or metadata;
- document text, credentials, authorization headers, or request bodies.

Product errors must remain stable and safe. Do not return `str(exc)`.

## Backup and Restore

Final files are durable data under
`CONTENT_ROOT/library/books/managed-uploads`. Upload rows are in PostgreSQL (or
Desktop Local SQLite). These must be backed up as one coordinated logical point.

- Self-host `lumora backup` does **not** include managed upload bytes.
- Desktop Local recovery archives do **not** include managed upload bytes.
- Self-host operators need a host-level snapshot of the App content tree paired
  with the SQL backup.
- Restoring SQL alone can leave missing assets; restoring files alone can leave
  orphans. Startup recovery fails known mismatches closed but cannot recreate
  missing content.

After restore, start App, allow reconciliation to finish, then verify upload
status and authenticated EPUB/PDF/MOBI/AZW/AZW3 reads before considering the restore healthy.

## Verification

Focused checks:

```powershell
uv run pytest \
  tests/test_content_upload_store_unit.py \
  tests/test_content_upload_validation_unit.py \
  tests/test_content_upload_service_unit.py \
  tests/test_content_upload_routes_unit.py \
  tests/test_content_upload_indexing_unit.py \
  tests/test_content_upload_recovery_unit.py \
  tests/test_content_upload_removal_unit.py \
  tests/test_content_upload_session_boundary.py -v

uv run pytest tests/integration/test_content_upload_api.py -m integration -v
pnpm check:api-types
pnpm --filter @lumoralingo/api typecheck
```

For a release, also run the Reading/EPUB/PDF/MOBI/AZW/AZW3 regression surfaces and the matching
backend gate from `docs/playbooks/post-change-verification.md`. Run real HTTP
journeys against the development backend for every newly accepted format before
committing that format expansion.
