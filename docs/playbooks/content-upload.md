---
name: Managed Learning-Content Uploads
description: Use when changing or operating authenticated Reading, Comic or audiobook imports, resumable sessions, validation, managed publication, recovery, deduplication, or account-only removal.
---

# Managed Learning-Content Uploads

## Contract

The upload API imports learning content into private Reading, Comic and Audiobook
Library Entries over shared canonical content. It is not a generic file store and does not provide an original-file
download API.

- Reading accepts EPUB, PDF, and DRM-free MOBI/AZW/AZW3 through the existing
  one-shot endpoint.
- Audiobook sessions accept MP3, AAC-in-M4A/M4B, compatible uncompressed PCM
  WAV, ZIP packages, and Web/Desktop folder manifests. Mobile supports direct
  audio and ZIP, not folder selection.
- Comic sessions accept one CBZ, CBR, ZIP, RAR or image-page EPUB archive. The
  explicit Comic destination is independent of overlapping Reading EPUB and
  Audiobook ZIP inputs; folders, 7z and PDF-as-comic are not accepted.
- Any authenticated account, including the trusted Desktop Local profile, may
  upload.
- Ready content requires the account's active Library Entry through
  `builtin:reading:local`, `builtin:visual-reading:local` or `builtin:audiobook:local`. Upload claims are private
  attribution, not standing permission.
- Reading deduplicates exact file SHA-256 within its domain and format.
  Audiobooks use a versioned package fingerprint over normalized accepted paths
  and bytes, so equivalent folder and ZIP packages converge. The unique upload
  identity is `(content_kind, format, sha256)`, not a cross-domain bare hash.
  Byte-object deduplication is a separate managed-storage concern.
- Newly received intake records an internal pending inclusion on its claim;
  activation consumes it with readiness and the Library Entry in one transaction.
  A ready duplicate includes only that requesting account. Replay/recovery never
  grants access from historical claims or revives a removed entry. Terminal
  failure clears pending inclusion; a new server-received intake is required.
  Audiobook session replay retains the original intent rather than creating one
  again. No pending intentions are inferred from old rows during migration.
- Changed accepted paths or bytes create a new immutable asset.
- Any included account may remove its own Library Entry. No public command
  globally deletes a shared upload asset, including for admins or Local profiles.
- Normal operation uses one App process. Runtime-managed backend blue/green may
  temporarily overlap two Apps on the same host and exact shared local volume.
  Upload transfer admission and session mutations use host locks during overlap;
  the one-hour start-rate counter remains process-local and resets per App boot.
  Startup recovery and independent collectors do not run against a live peer.
  Optional monthly counters use the database, not those process-local counters.
  This does not make general multi-host operation supported. See
  [Single-host deployment](self-host-release.md#backend-bluegreen-updates).

The owning implementation is `app/services/content/upload/`. Routes must call
`ContentUploadModule`; they must not coordinate storage, database states,
validation, indexing, or cleanup themselves.

`content/runtime.py` is App-lived: one upload module, admission owner, task
registry, session-mutation lock set, and managed-file worker/cache/client owner.
HTTP dependencies reuse the startup module, never construct a module per request.
Until database checks and upload recovery succeed, upload routes fail closed.
The outer lifespan stops admission and drains owned upload/native work before
closing managed storage, including later startup failure or repeated shutdown
cancellation. There are no import-time global upload task registries. The runtime
injects this same managed-file owner into Reading, Comic and Audiobook intake;
local/S3 publication uses `CONTENT_STORAGE_BACKEND`. Remaining reader/client
cutovers and qualification stay tracked in the feature plan. These incremental changes are not an
independently deployable storage rollout.

## HTTP API

All routes require normal bearer authentication or the existing trusted
Desktop Local profile header.

### Reading import

```http
POST /api/content/uploads
Content-Type: multipart/form-data

file=<one EPUB, PDF, MOBI, AZW, or AZW3 file>
```

The form must contain exactly one `file` part. This compatibility endpoint is
Reading-only. The response is normally `202` and includes the claim
`upload_id`, canonical `asset_id`, status, format, byte size, timestamps, and
safe error metadata. An already-ready duplicate may return `200` with
`reused=true`.

The API never returns the content hash, storage path, uploader ID, parser
exception, or document body. `item_id` and `source_item_id` appear only after
the asset is ready.

### Resumable Comic and audiobook sessions

```http
POST   /api/content/uploads/sessions
GET    /api/content/uploads/sessions?active=true
GET    /api/content/uploads/sessions/{session_id}
PATCH  /api/content/uploads/sessions/{session_id}/files/{file_id}
POST   /api/content/uploads/sessions/{session_id}/complete
DELETE /api/content/uploads/sessions/{session_id}
```

Create a session with `content_kind="audiobook"`, `input_kind` of
`file|zip|folder`, a display name, and one to 2,048 normalized relative-path and
size declarations. Append chunks with
`Content-Type: application/offset+octet-stream` and `Upload-Offset`; chunks are
bounded to 4 MiB and the response returns the next committed offset. Completion
requires every server-committed byte, then validates, fingerprints, publishes,
and links the session to the canonical upload claim. The row-locked
`receiving -> finalizing` transaction is the durable processing intent; only its
winner schedules work, after releasing the DB session. Repeated completion reads
canonical state without starting another validator. Startup reconciliation can
resume that same intent if the process stopped before task creation. Cancellation
uses the same row lock, so it cannot remove an intake that won completion.
App-lived per-session mutexes are weakly retained while requests wait/use them,
not accumulated forever for completed session IDs. Creation and completion drain
their committed operation even if the HTTP caller cancels. An ambiguous chunk
commit never truncates against an old offset: the next request or restart first
reads the canonical SQL offset and removes only uncommitted surplus. Expiry waits
for the same session mutex and rechecks the deadline before deleting input.
These HTTP admission rules are not a claim of exactly-once provider execution
across different intakes.

For Comic, use `content_kind="comic"`, `input_kind="file"` and exactly one archive
file declaration, including for ZIP/EPUB. The same chunk/completion contract and
shared capacity owner apply. Content sniffing and the existing Comic parsers must
find valid image pages; an incompatible file never silently changes destination.
The schema boundary is Alembic `f9c2d5e7a081` / Desktop ledger 17. It preserves
existing rows and refuses downgrade while any Comic asset or session exists.

Receiving sessions expire 12 hours after the last committed chunk. Active
session discovery lets a client recover after restart; because the browser or
mobile picker grant is not durable, the user may need to reselect the same
source before transfer resumes. Canceling removes incomplete session bytes.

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
DELETE /api/content/library-entries/{kind}/{item_id}
```

`kind` is `reading` (including PDF), `comic`, or `audiobook`; `item_id` is the
stable domain catalog identity, not an upload asset/object ID. Removal is scoped
to the authenticated account, idempotent, and returns the retained-learning
contract. Admin status cannot remove somebody else's entry through this route.
Progress, notes, reviews, claim history and other accounts' entries remain.

The command cancels this account's outstanding inclusion intent under the same
item-first lock as activation. An older accepted intake whose item association
is resolved later cannot override a newer removal; only a new received intake
can revive it. While pending, the claim timestamp records the latest accepted
intake, not background retries. Do not mutate pending claim attribution outside
that intake owner.

For managed publications, only last-entry withdrawal detaches byte liveness and
starts the 30-day retirement window. The request never scans, reparses, deletes
provider bytes, deactivates a shared SourceItem, or deletes downloaded device
copies. Web and Mobile now expose account-only confirmation through the shared
`useLibraryEntryRemoval` owner; see [source-library client removal](content-source-subscriptions-v1.md#account-only-removal-in-clients).
Filesystem inventory replacement/cleanup and native/Electron/provider
qualification remain gates in the managed-storage plan. The old global
`DELETE /api/content/uploads/assets/{asset_id}` route and client wrappers are
removed. Internal recovery can still reconcile already-recorded legacy global
removals; this is not a new product deletion endpoint.

## Lifecycle and Visibility

Public asset states are:

```text
queued -> validating -> indexing -> ready
                      \-> failed
ready|failed -> removed
```

Audiobook intake also has a durable transfer lifecycle:

```text
receiving -> finalizing -> linked
          \-> failed | canceled | expired
```

`publishing` and `removing` are internal crash-recovery asset states. Responses
map them to `validating` and `removed` respectively. A linked session follows
its upload claim while the client polls.

Reading intake no longer publishes into a scanned folder. Its received generation
owns a bounded native preparation job, complete managed component receipts, and
a targeted index/publication transaction. `SourceItem.detail_json.storage_mode`
is `managed`; legacy scans may neither overwrite nor deactivate these items.
Originals, exact converted EPUBs, packed canonical members and image maps are
published before Ready. Catalog/unit identities survive a later byte rebuild.
Current pending inclusion is consumed atomically; withdrawal during preparation
does not restore access, and an unclaimed complete publication retires its bytes.
EPUB/PDF cover preparation runs in that same worker and publishes small bounded
thumbnail/large variants before shelf metadata activation; original EPUB images
keep their member mappings. Optional unavailable raster work does not reject the
book, while failed derivative writes/publication cannot leave live aliases.
Ordinary product readers use their separate managed-reference owners.

Audiobook intake also publishes validated components directly. A directory-only
ZIP preflight admits expanded and copied preparation bytes plus bounded metadata
and cover overhead into the shared workspace budget. The validator runs once;
its package fingerprint and component evidence bind the immutable audio, original
subtitles, metadata, cover and directory. Logical M4B chapters reference the same
recording, not separate audio copies. Activation commits the targeted index,
typed publication, current private inclusions and linked session together.
Transitional scans cannot overwrite or deactivate these managed items/units.
Normal catalog, source-library, unit, bundle, and media reads require an `active`
item; their remaining managed-reader cutovers are separate acceptance gates.

Comic sessions fingerprint their received immutable archive and use the same
generation-fenced package claim/activation boundary as Audiobook. A supervised
worker builds the complete page directory; qualified ZIP pages retain exact
member mappings while alternate-codec ZIP/RAR originals are prepared and released
one page at a time. No extraction tree or scanned publication is retained. The
source, all required page/cover mappings and directory receipts precede Ready.
Small thumbnail/large cover derivatives are prepared in the native worker and
published independently of the original cover-page alias. Their metadata and
receipts activate atomically with the shelf entry.
The shared workspace covers bounded page scratch, covers and metadata; the original
session input retains its separate reservation. Current reader routes can serve
the publication after every receiving/preparation file is deleted. Replay cannot
restore a removed entry, and fresh intake can reattach/rebuild stable identities.

The module activates a source item only after all applicable ready checks pass:

- source checksum/fingerprint and managed identity match the asset;
- index status is `indexed` and at least one active unit exists;
- EPUB and converted MOBI/AZW/AZW3 have an active parsed EPUB artifact;
- PDF has the exact indexed source revision;
- an audiobook manifest resolves only bounded managed media, cover, subtitle,
  and derived-transcript paths and its indexed track count matches.

A failed Reading candidate releases its component preparation references and
workspace without replacing a previous active publication. Partial provider
publication is a terminal upload failure, not an automatic retry queue. An
explicit new upload can reuse retained bytes or rebuild deleted bytes against
the same domain IDs. Audiobook component scopes follow the same receipt/reference
cleanup rule, without publishing into the legacy scanner tree. There is no
separate upload-retry endpoint.

Reading assigns a unique `processing_id` when received bytes win a new attempt.
An explicit re-upload of a failed asset preserves the asset/claim identities but
gets a distinct staging token; it never overwrites an older worker's input.
Only the queued generation may claim validation. Status, failure, readiness and
recovery mutations check that token, and staging cleanup targets its own token.
If the previous worker has recorded failure but is still draining, the one new
received generation waits behind it in the App registry. HTTP duplicates do not
replace that continuation; shutdown drops local callbacks, not the durable queued
intent. Startup protects tracked generation paths from stale-file cleanup and
resumes only nonterminal intent. The nullable identity was added without replaying
historical rows by Alembic `e8b1c4d6f970` / Desktop ledger 16.

Audiobook generations use the accepted session ID. Different sessions for the
same package join the current operation; they do not become another publisher.
Only a fresh received session can replace failed ownership. Historical replay
cannot create new inclusion intent or restart a terminal failure. Publication,
indexing, failure, cleanup and startup recovery check the token. App-local weak
locks drain the prior publisher before a successor. Managed recovery resumes only
the original finalizing session and rechecks its durable received input; it never
looks for a scanned publication directory. A fresh intake may reattach retained
receipts or rebuild deleted bytes against the same item/unit IDs. This is not
multi-process exactly-once execution. Ambiguous provider-journal reconciliation remains a separate requirement.

## Storage and Persistence

Reading, Comic and Audiobook durable bytes are managed local objects or immutable S3
receipts. Local preparation is temporary, not readiness or inventory. Previously
published Audiobook directories remain only until explicit migration:

```text
CONTENT_ROOT/
├── .managed-objects/   # local immutable objects; S3 receipts live in SQL
├── .managed-work/      # bounded leased preparation and file-only read cache
├── library/audiobooks/managed-uploads/
│   └── <asset-prefix>/<asset-id>/
│       ├── manifest.json
│       ├── media/
│       ├── cover/
│       ├── source-subtitles/
│       └── derived/transcripts/
└── staging/content-uploads/
    ├── incoming/
    ├── sessions/
    ├── work/
    └── removed/
```

Client filenames are never used as publication paths. Reading preparation uses
generated logical aliases and non-private fallback titles. Audiobook
`manifest.json` is backend-generated. Do not put uploader IDs or private original
names into shared publications or `SourceItem.detail_json`.

Persistence is split deliberately:

- `content_upload_sessions` and `content_upload_session_files` own private,
  incomplete resumable intake and committed offsets;
- `content_upload_assets` owns canonical identity, content kind, and lifecycle;
- `content_upload_claims` owns private uploader attribution/name and an internal,
  one-use pending inclusion from verified intake, never a permanent access grant;
- `library_entries` owns current account inclusion/removal;
- `source_items` / `source_item_units` remain the shared content index.

Asset readiness and inclusion lock the stable item before the asset/claims.
Provider/validation/index waits never cross this transaction. Domain identity and
pending-intent conversion is Alembic `d7a0b3c5e869` / Desktop ledger 15; existing
claims start with no pending intent and existing entries/history remain intact.

`ContentUploadModule` uses `ContentUploadStore` for reception and legacy session
staging; `ManagedFiles` owns new Reading/Comic/Audiobook durable bytes and receipt/reference
lifecycle. Do not add provider branches to routers. `reading_preparation.py`
runs validation/conversion and exact candidate construction in one fresh bounded
worker. It keeps originals and the exact converted EPUB, not another persistent
conversion cache; neither a library-wide refresh nor a second semantic parse is
part of activation.

One-shot reception reserves its maximum bytes before writing, shrinks to measured
received bytes after completion, and retains that reservation until its own input
is deleted or the App stops. Native work reserves a 2 GiB workspace separately
from that input, sharing the materialization budget and free-space headroom. Only
idle cache entries may be evicted; overload fails safely. Resumable sessions reserve
their entire declared size before initialization, retain it across chunk transfer
and preparation, and release it only after actual input deletion or App shutdown.
Committed offsets account already-written bytes without freeing the logical
reservation. Audiobook preparation independently admits its expanded/copied size
plus bounded overhead. These are conservative portable limits, not OS quotas.

Startup restores all durable intake reservations before scheduling jobs or opening
upload admission. Already-written bytes do not require a second copy's free space.
Reducing the configured budget below retained input fails startup closed; restore
adequate capacity instead of deleting valid sessions automatically. Initialization
failure cleans partial directories; an attempted commit with an uncertain outcome
retains input until SQL-driven restart reconciliation. Failed deletion retains its
reservation. Periodic orphan/provider-journal maintenance remains a separate gate.

Do not directly rename managed directories or edit these rows during normal
operation. Use the upload module so filesystem and database transitions remain
recoverable.

## Explicit Fresh Bulk Intake

`scripts/import_managed_content.py` is an offline operator entrypoint for **new
intake**, not a directory scanner or a historical-ID migration. It calls the same
upload owner and validators as HTTP, so ordinary format, disk, concurrency and
hourly-start limits still apply. It never deletes acquisition inputs, assigns an
implicit owner, or retries terminal uploads.

Select an active numeric account and every input explicitly in a version-1 JSON
manifest. Paths are relative to the separately approved acquisition root:

```json
{
  "version": 1,
  "owner_id": 1,
  "items": [
    {
      "kind": "reading",
      "input_kind": "file",
      "name": "My book",
      "files": [{ "path": "books/book.epub", "relative_path": "book.epub" }]
    }
  ]
}
```

Reading and Comic accept exactly one file; Comic ZIP/EPUB remains `kind: comic`
with `input_kind: file`. Audiobook accepts `file`, `zip`, or `folder`, whose files
are individually declared with their normalized package-relative names. There is
no folder expansion. Manifests are capped at 8 MiB/1,024 items, with at most 2,048
files per item; unsafe, linked, duplicate, missing or changed inputs fail closed.

1. Stop App/writers before apply. The offline flag is an operator assertion, not
   a distributed maintenance lock. Use the normal private configuration loader;
   never print connection strings or copy secret files into a manifest.
2. Review `uv run scripts/import_managed_content.py --manifest <manifest.json> --source-root <root> --dry-run`.
   It checks the owner and hashes selected input without creating upload intent.
3. Apply the exact reviewed inventory with the same arguments, replacing
   `--dry-run` with `--apply --expected-fingerprint <sha256> --acknowledge-offline`.
   The fingerprint binds root, owner, manifest and bytes. The bytes actually read
   into intake are checked again before reception completes.
4. Items run sequentially. Cancellation drains the current admitted item and
   never starts another. A failure stops the batch, retains existing recovery
   evidence, and exits nonzero; inspect its safe per-item result and poll the
   ordinary upload owner before deciding on a new run.
5. Re-running apply is **fresh intake**, not a resumable migration journal. It may
   explicitly restore that owner's removed entry under ordinary deduplication
   rules. Existing historical learning identities require the separate migration
   procedure; this command does not promise to preserve identities of unmanaged
   source folders. Keep originals and verify authenticated product reads.

## Client Upload Experience

Client uploads use the shared `ContentUploadQueue` from
`packages/shared/src/utils/contentUploadQueue.ts`. The queue is in-memory,
account-scoped, and intentionally processes one source at a time to match the
default per-user backend admission limit. Account/backend changes abort and
retire the old queue. Filename filtering is only an early UX check; backend
signature, codec, structure, protection, and size validation remain
authoritative.

`useContentUploadSelection` is the shared destination owner. When Comics is
available in the client, generic EPUB asks for Reading or Comic, and ZIP asks for
Audiobook or Comic. With Comics off, EPUB still goes to Reading and ZIP to
Audiobooks; Comic-only formats are unsupported. This does not change server
upload permissions. No part of a batch with unresolved destinations uploads
before **Add** confirms every file. Later selections cannot implicitly confirm
an open chooser. Shelf-specific Add actions supply their explicit destination;
incompatible formats are rejected, never reclassified silently. Cancel, account
or destination-policy changes, and unmount discard retained picker grants and
drafts. Retired picker and chooser callbacks cannot submit or clear a newer
selection.

Report skipped files only when filename preflight rejects part of a selection
that can proceed. If nothing is accepted, use the unsupported-selection notice.
A server format rejection is not a preflight skip. Report definitive,
non-retryable format rejections once through the transient notice or toast. These
rejections do not appear in the persistent progress UI; retryable failures do.

The API filename classifier retains its compatibility defaults (EPUB -> Reading,
ZIP -> Audiobook), but product generic pickers/drop flows must use this explicit
selection owner before constructing upload sources. Comic ZIP/EPUB always use
`content_kind="comic", input_kind="file"`; they are not Audiobook ZIP packages.

Web and the Desktop renderer own the global experience in
`apps/web/src/features/content-upload/ContentUploadExperience.tsx`:

- app-wide drag/drop and generic pickers accept formats for the enabled
  destinations and ask only when more than one destination is available;
  multiple loose audio files become separate books;
- Books, Comics and Audiobooks shelf actions select their own destination;
  Comic accepts CBZ/CBR/ZIP/RAR/image-page EPUB;
- the Audiobook library exposes **Add file** and, where the browser supports
  directory selection, **Add folder**;
- Comic/Audiobook transfer shows committed bytes/percentage and supports pause,
  resume, cancel, and same-source reselect, followed by validation/indexing;
  reselect cannot change a session's destination or input kind. Resume refreshes
  server-committed offsets before sending more bytes; already-finalizing sessions
  poll without accessing expired picker grants;
- canceling an in-flight Reading transfer stops waiting book transfers first.
  It does not remove accepted imports or cancel unrelated Comic/Audiobook work;
- one compact bottom-corner status names the current source and exposes safe
  retry/replacement actions without showing backend exception text;
- multiple selections remain sequential even though the UI presents one current
  source at a time;
- queue-owned uploads suppress per-file library invalidation; a successful batch
  refreshes mounted own-account Reading/Audiobook/Comic views and source summary.
  Comic refreshes both catalog and progress previews. Retired-account completions
  do not publish a fresh-account notification.

Mobile owns its queue provider, global progress bubble, and tab indicator under
`apps/mobile/src/features/content-upload/`. The native picker accepts the same
single-file destinations without first copying a potentially 2 GiB source into
app cache. Its native destination sheet uses the shared selection policy.
Mobile has **Add file**, but no folder selector.
The persistent bubble shows byte progress and pause/resume/cancel/reselect
controls above authenticated tab/player chrome, never on authentication screens.
When a file grant needs reselection, show an accessible file-picker icon and no
progress animation. The Library tab keeps its navigation label while work is
active and shows attention for failures still present in the progress bubble.
Do not turn each chunk or poll update into a toast.

The backend commits indexed readiness and private inclusion atomically, then
invalidates account projections. Shelf/summary/Continue cache reads include live
durable membership on every request, so the old pre-activation projection cannot
survive the commit even before another process receives cache invalidation.
Do not replace this rule with cached permission or grant from historical claims.

Use the Storybook groups `Patterns/Web/Content Upload` and
`Patterns/Mobile/Content Upload` to review every upload presentation state:
pre-drop guidance, picker actions, byte progress, paused/reselect/checking
states, multi-file processing, completion, retryable and replacement failures,
neutral unsupported selection, explicit EPUB/ZIP destination choices and paused
Comic transfers in Light/Dark, and Mobile Library-tab indicators. Stories must
render the production presentation components rather than copied markup.

## Validation and Security

Reception streams bounded chunks and never holds a database session while
reading, hashing, extracting, probing, copying, or indexing bytes. Validation
runs outside database sessions in a fresh process with timeout and RSS bounds.
Native descendants (for example 7-Zip/Calibre) belong to that bounded worker too:
establish a POSIX process group or Windows kill-on-close Job before invoking
user work, terminate the whole owned tree on success/error/timeout/cancellation,
and drain teardown even under repeated cancellation before releasing input or
workspace leases. `process_isolation.py` and `process_tree.py` own this boundary.
The child handshake supplies its actual interpreter PID: a Windows venv launcher
PID may be different. Windows teardown also waits on native process handles,
not only Job accounting, before releasing files. A worker result does not
authorize leaving a native child behind. Use resolved native tool executables,
not Windows App Execution Alias/broker delegation; a process group/Job is not a
security sandbox for deliberately detached work. Do not replace this ownership
with a one-time PID-tree snapshot or kill unrelated processes by executable name. The legacy unbounded executor path is
separate and must not be used for admitted upload preparation.

The backend treats extension, client MIME, metadata, and relative paths as
untrusted. It rejects empty, mismatched, corrupt, encrypted/password-protected,
DRM-indicated, path-escaping, duplicate-path, or structurally unsafe input. EPUB
uses existing archive/package bounds. PDF uses bounded PDFium opening,
page-count, and finite-geometry checks. MOBI/AZW/AZW3 checks Palm/MOBI headers,
text bounds, encoding, and DRM flags before bounded Calibre conversion; imports
require `EBOOK_CONVERT_BINARY` or a working `ebook-convert` on `PATH`.
`tests/integration/test_managed_converted_reading_upload.py` uses installed Calibre
to generate synthetic MOBI/AZW3, then exercises supervised HTTP intake, exact
converted-EPUB retention, source-independent chapter reads and private duplicate
inclusion/withdrawal. Its AZW case is the supported DRM-free MOBI container under
an AZW extension, not encrypted Kindle-format coverage. Test generation and
runtime conversion use owned Calibre profiles and supervised temporary space;
this does not establish live-provider or other-platform converter acceptance.

Audiobook validation probes actual containers/codecs: MPEG Layer III MP3,
AAC-LC (`mp4a.40.2`) in M4A/M4B, and mono/stereo 8/16/24/32-bit uncompressed PCM
WAV. It does not transcode. ZIP extraction is bounded and fail-closed; direct,
ZIP, and folder forms feed the same normalized package contract. Only root
bounded `metadata.json`, one unambiguous root/embedded cover, and stem-matched
SRT/VTT/LRC sidecars influence publication. Unknown files are ignored for the
package fingerprint; unsupported audio formats fail instead of being skipped.

This means “accepted by bounded format validation,” not “antivirus certified.”
Do not weaken archive/media limits or add a format without a specific validator,
indexing proof, fail-closed tests, and real-backend E2E coverage.

## Configuration

Defaults:

```env
CONTENT_UPLOADS_ENABLED=true
CONTENT_UPLOAD_MAX_BYTES=268435456
CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES=2147483648
CONTENT_UPLOAD_SESSION_TTL_SECONDS=43200
CONTENT_UPLOAD_MAX_ACTIVE_PER_USER=1
CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL=2
CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR=10
CONTENT_UPLOAD_MIN_FREE_BYTES=2147483648
CONTENT_UPLOAD_STALE_PART_SECONDS=86400
AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES=720
```

`CONTENT_UPLOAD_MAX_BYTES` remains the Reading one-shot limit.
`CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES` bounds received bytes, declared ZIP
expansion, and accepted logical audiobook bytes. The session TTL advances only
after a committed chunk. The playback-token lifetime accommodates native media
players issuing later Range requests; clients fetch these URLs live and must not
persist them. The free-space reserve applies before reception and publication.
Admission has no unbounded wait queue; overload and hourly starts return `429`
with `Retry-After`.

An optional [upload policy](environment-configuration.md#optional-business-policies)
can narrow server limits independently for `reading`, `audiobook` and `comic`.
Without one, self-hosted uploads have no monthly limit. Local-Only profiles do
not use account policies. New restrictions do not hide or cap existing library
entries. The App and applied managed imports use the same intake; a dry run
does not reserve slots.

- Admission is scoped to authenticated account, kind and UTC calendar month.
  Reading reserves after bounded reception identifies the asset. A resumable
  package reserves once at creation, before accepting chunks. Its declared
  total and the admitted audiobook expansion ceiling survive restarts.
- The transaction serializes competing admissions (PostgreSQL advisory lock or
  SQLite writer). Moving a session hold to a canonical claim is atomic.
  Only successful Library Entry inclusion converts a hold to use. Failure,
  cancellation and expiry release holds; withdrawal never refunds prior use.
  An already active duplicate adds no use. Re-including the same asset in the
  same month counts at most once. While full, a new session cannot start even
  if its bytes would eventually match an existing package.
- UTC rollover needs no scheduled reset: recovered work keeps its original
  month. No usage is inferred from pre-migration claims or sessions. Migrate
  before enabling the override and drain workers that do not understand it.
- Policy denials use the existing error envelope: `403` for a disabled kind,
  `413` for excessive size, `429 content.upload.monthly.limit` for a full
  month (not the hourly retry timer), and `503` for an unavailable policy.
  Size limits never relax transfer, archive, validation or storage safeguards.

For Self-host, edit `/opt/noquitlingo/shared/.env`, then recreate App:

```bash
sudo noquitlingo compose up -d --no-build --no-deps --force-recreate app
sudo noquitlingo status
```

`docker restart` does not reload environment values.

## Restart Recovery

On backend startup, after database readiness and before upload admission:

1. the App-owned runtime releases abandoned received-upload component preparation
   holds, preserving the current resumable generation and all domain references;
2. pending/failed managed-object journals are keyset-paged and exact receipts
   recovered outside SQL, without repeating PUT or reviving explicitly failed
   operations;
3. stale unowned incoming/work/session paths are removed by upload recovery;
4. receiving session files are reconciled to durable offsets (extra physical
   bytes are truncated; missing committed bytes fail closed);
5. expired receiving sessions are retired and finalizing sessions are resumed;
6. `queued`, `validating`, `publishing`, `indexing`, and `removing` assets are
   reconciled independently;
7. staged/final identity is rechecked and already-indexed items may complete
   without rebuilding; missing or mismatched storage fails closed.

One malformed record must not block another record's recovery. Database-wide
failures keep upload admission closed. Shutdown drains the current startup SQL
page rather than abandoning driver initialization, then drains process-owned
jobs; durable states resume on the next start. Managed-object collection has its
own bounded hourly owner, not an automatic retry queue for failed uploads.
See [S3 storage foundation](s3-storage-foundation.md#app-owned-startup-recovery-and-collection)
for exact operation-key ownership, exclusions, and outstanding recovery gates.

Operational guidance:

- Poll the session/claim first; do not infer status from filesystem presence.
- If reception was interrupted, list active sessions and resume from each
  server-committed offset after reselecting the same source when required.
- If finalization/indexing was interrupted, restart/recreate App and poll again.
- For a retryable terminal failure, start a fresh upload of the original source.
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

Reading durable data is in managed object receipts (local `.managed-objects` or
S3); legacy Audiobook bytes still live under
`CONTENT_ROOT/library/audiobooks/managed-uploads`. Historical Reading acquisition
folders must remain until the explicit migration is qualified. Upload/session,
publication and entry rows live in PostgreSQL (or Desktop Local SQLite). Back up
SQL and all referenced durable objects as one coordinated logical point; temporary
workspaces are not the backup authority.

- Self-host `noquitlingo backup` does **not** include managed upload bytes.
- Desktop Local recovery archives do **not** include managed upload bytes.
- Self-host operators need a host-level snapshot of the App content tree paired
  with the SQL backup.
- Restoring SQL alone can leave missing assets; restoring files alone can leave
  orphans. Startup recovery fails known mismatches closed but cannot recreate
  missing content.

After restore, start App, allow reconciliation to finish, then verify upload
status, authenticated Reading reads, audiobook catalog/player reads, signed
media access, and an audio Range request before considering the restore healthy.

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
  tests/test_content_upload_session_boundary.py \
  tests/test_audiobook_upload_validation_unit.py \
  tests/test_audiobook_upload_session_unit.py \
  tests/test_audiobook_provider.py \
  tests/test_audiobook_managed_access_unit.py \
  tests/test_audiobook_playback_token_service_unit.py -v

uv run pytest tests/integration/test_content_upload_api.py -m integration -v
uv run pytest tests/test_managed_bulk_import.py tests/integration/test_managed_bulk_import.py
pnpm check:api-types
pnpm --filter @noquitlingo/api typecheck
pnpm --filter @noquitlingo/shared test -- contentUploadQueue.test.ts
```

For a release, also run the Reading and Audiobook regression surfaces and the
matching backend/client gates from `docs/playbooks/post-change-verification.md`.
Run real HTTP journeys against the development backend for direct audio and ZIP
or folder packages, including resume, catalog visibility, media-token access,
and a Range request, before committing a format expansion.
