# Managed Audiobook Upload Implementation Plan

**Status:** Implemented and verified.

**Goal:** Extend the existing authenticated learning-content upload system so users can add audiobooks from Web, Desktop, and Mobile without changing the current Reading upload contract.

**Architecture:** Keep one deep `ContentUploadModule` as the lifecycle boundary, add an internal Reading/Audiobook adapter seam, and add a small resumable session protocol for large audiobook inputs. Validate and canonicalize audiobook packages outside database sessions, publish immutable managed audiobook directories, index them into `builtin:audiobook:local`, and authorize managed catalog/media access without breaking the intentionally unauthenticated Desktop loopback view of operator-managed audiobooks.

**Stack:** FastAPI, SQLAlchemy 2.0 async, Alembic, Desktop SQLite schema revisions, local `CONTENT_ROOT` storage, Mutagen/Pillow/stdlib parsers, React/Vite, Expo React Native, `expo-file-system`, shared TypeScript packages, and the existing content index/client-cache infrastructure.

---

## 1. Locked Product Scope

1. This release adds **audiobook uploads only**. Comic uploads remain a later project.
2. Existing Reading uploads remain unchanged and continue accepting EPUB, PDF, MOBI, AZW, and AZW3 through `POST /api/content/uploads`.
3. Managed audiobook uploads accept:
   - MP3 containing MPEG Layer III audio;
   - M4A or M4B containing supported AAC audio;
   - RIFF/WAVE containing compatible uncompressed PCM audio.
4. This release does **not** accept OGG, Opus, FLAC, AA, AAX, ALAC-in-M4A, video-only MP4, DRM/encrypted media, or mislabeled/corrupt files. Existing operator-managed OGG books keep working; OGG is excluded only from the managed upload path.
5. Import shapes:
   - one direct audio file creates one audiobook;
   - one ZIP creates one multi-track audiobook;
   - one selected folder creates one multi-track audiobook on Web/Desktop;
   - multiple loose selected audio files create separate audiobooks;
   - Mobile supports direct audio and ZIP, not folder selection.
6. Global upload entry points accept direct audio and audiobook ZIP files. The Audiobook library also exposes **Add file** everywhere and **Add folder** on Web/Desktop.
7. There is no review wizard. A successfully transferred package proceeds directly through checking and indexing.
8. Track order is deterministic:
   - valid embedded M4A/M4B chapters define chapter order within that media file;
   - otherwise files use natural sort over normalized relative paths (`2` before `10`, including disc/folder components);
   - embedded metadata may improve labels but never changes grouping or order.
9. Safe embedded metadata may provide title, author, narrator, description, chapter labels, and one cover. A package may additionally contain:
   - one root `metadata.json` with bounded `title`, `author`, `narrator`, and `description` strings;
   - one root JPG, JPEG, PNG, or WebP cover;
   - SRT, VTT, or LRC sidecars matched to tracks by relative directory and stem.
10. Uploaded metadata cannot set paths, URLs, `canonical_id`, source IDs, item IDs, authorization fields, or other trust-sensitive values. Unknown fields are ignored; invalid recognized values fail with safe product errors.
11. A book without a transcript becomes ready for casual playback. Existing user-triggered transcription remains available; upload does not start transcription automatically.
12. Ready books join the shared authenticated `builtin:audiobook:local` collection. Any signed-in user may upload. Only an admin or trusted Desktop Local operator may remove a ready managed asset.
13. Removal tombstones the package fingerprint and retains claims, progress, transcription job rows, and learning records.
14. Exact duplicate packages converge on one canonical asset using a versioned package-content fingerprint. Folder and ZIP forms with the same normalized accepted files and exact file bytes converge even when ZIP compression or entry order differs.
15. Changed accepted bytes or accepted paths create a new immutable edition. The system does not replace the old edition or migrate progress automatically.
16. Audiobook transfer is resumable, with a maximum of **2 GiB** for received package bytes, total declared ZIP expansion, and accepted logical package bytes.
17. The server-side session survives process restart. A client can rediscover it after account/backend restoration and may ask the user to reselect the same source after app/page restart.
18. Transfer UI shows committed bytes and percentage, followed by honest **Checking** and **Adding to Audiobooks** phases. Pause/resume/cancel apply while bytes are still being received.
19. An incomplete receiving session expires 12 hours after its last successfully committed chunk. Status polling does not extend expiry.
20. Keep the existing admission/rate model and free-space reserve. Do not add a durable user quota ledger in this release.
21. Do not transcode audio. Validate the actual container/codec and reject media outside the cross-platform contract.
22. Uploaded media stays outside ordinary SQL/Desktop recovery archives. Operators still need a coordinated database plus `CONTENT_ROOT` host-level snapshot.

---

## 2. Relevant Current-State Findings

The implementation should extend these existing systems rather than build parallel ones:

- `docs/playbooks/content-upload.md` defines the current managed Reading lifecycle, exact-byte deduplication, private uploader claims, admin removal, startup recovery, and backup boundary.
- `app/services/content/upload/module.py` already owns accepted assets, claims, background processing, recovery, removal, and status projection, but currently hard-codes Reading validation, paths, and `refresh_content_index(scope="reading")`.
- `app/services/content/upload/store.py` is a useful filesystem seam, but publication and path resolution currently assume `library/books/managed-uploads` and one file per asset.
- `content_upload_assets` currently has a globally unique `sha256`, no content kind, and one `storage_rel_path`; `content_upload_claims` already models per-user private attribution correctly.
- Current client upload coordination is in-memory, account-scoped, and sequential. It has no byte progress, pause/resume, or server-session recovery.
- `AudiobookProvider` already supports operator-managed single/multi-track directories, SRT/VTT/LRC, covers, and M4A/M4B chapters under `CONTENT_ROOT/library/audiobooks`.
- The current provider sorts filenames lexicographically, spreads trusted `metadata.json` into bundles, and scans the filesystem on catalog reads. Those behaviors are acceptable for operator-owned directories but are not safe or sufficient for untrusted managed packages.
- `audiobook_content_indexer.py` already publishes `builtin:audiobook:local`, `SourceItem`s, and track units, but currently marks every discovered item active immediately.
- Audiobook catalog, bundle, tracks, audio, and cover routes are currently unauthenticated. Progress and transcription routes are authenticated.
- Desktop has a deliberate unauthenticated loopback audiobook plane. It must continue exposing operator-managed local folders while excluding authenticated managed uploads.
- Web can merge the active backend catalog with the independent Desktop loopback catalog. The current “shared backend” shortcut prefers the unauthenticated loopback result and must change so it does not hide managed uploads.
- Player core caches intentionally remove signed media credentials. Managed audio therefore needs a separate live-only media-access request, like Podcast playback, rather than embedding a reusable credential in persisted player data.
- `mutagen`, Pillow, and `soundfile` are already direct backend dependencies. FFmpeg exists in the production image but is not guaranteed in Desktop, so upload acceptance must not depend on a system FFmpeg binary.
- PostgreSQL uses Alembic while Desktop Local SQLite uses the immutable revision ledger in `app/db/local_schema.py`; both must evolve together.

### Industry conventions checked

The selected product shape follows common audiobook import conventions without adopting a larger publication standard:

- Audiobookshelf models one book as a folder containing one or more naturally ordered audio files and supports folder upload.
- LibriVox commonly offers whole-book ZIP and M4B downloads.
- BookPlayer supports common direct audiobook files and ZIP imports.
- W3C Audiobooks defines reading order/package concepts but does not require one audio codec set.
- Apple Books supports importing common audiobook audio files.
- Browser, Android Media3, and Apple playback support overlap reliably on MP3, AAC-in-MP4, and compatible PCM WAV; OGG is not a safe iOS-wide contract.

References are listed in section 15.

---

## 3. Module Architecture

### 3.1 Keep one external lifecycle boundary

Extend `ContentUploadModule`; do not let routers or clients coordinate hashes, storage, validation, indexing, dedupe, claims, or cleanup.

The external module should own operations equivalent to:

```python
class ContentUploadModule:
    async def accept_reading(...): ...              # current one-shot path
    async def create_session(...): ...
    async def get_session(...): ...
    async def list_active_sessions(...): ...
    async def append_session_chunk(...): ...
    async def complete_session(...): ...
    async def cancel_session(...): ...
    async def get_upload(...): ...
    async def list_for_user(...): ...
    async def remove_asset(...): ...
    async def resume_pending(...): ...
```

Exact signatures should use typed request/results. The guarantees are more important than method names:

- no `AsyncSession` remains checked out while reading request bodies, hashing/copying files, extracting ZIPs, probing media, waiting for worker admission, publishing directories, or waiting for an index refresh;
- every returned session has durable database state;
- offset updates are monotonic and retry-safe;
- exact duplicates converge under races;
- one malformed upload cannot block startup recovery or unrelated uploads;
- public errors contain stable codes, never paths, raw parser/provider messages, or uploaded metadata.

### 3.2 Add an internal domain adapter seam

Move Reading-specific decisions behind an internal adapter and add an Audiobook adapter. Avoid format checks scattered through the lifecycle module.

```text
ContentUploadModule
├── resumable session intake and ownership
├── canonical asset/claim lifecycle
├── recovery and removal dispatch
└── domain adapters
    ├── ReadingUploadAdapter
    │   └── existing single-file validation/publication/index checks
    └── AudiobookUploadAdapter
        └── package validation, publication, audiobook indexing/readiness
```

A private adapter protocol should own only domain differences, such as:

- validating/canonicalizing staged input;
- publishing and finding final bytes;
- determining the index scope and managed item identity;
- checking the ready invariant;
- quarantining/removing domain storage;
- reconciling recovery after a crash.

Do not create a generic file-vault framework, object-store abstraction, or plugin system. There are exactly two in-repository adapters in this plan.

### 3.3 Separate transfer sessions from canonical assets

A resumable session represents private, incomplete intake before the canonical package fingerprint is known. A `ContentUploadAsset` still represents the shared immutable result after validation/canonicalization.

Lifecycle:

```text
session: receiving -> finalizing -> linked
                    -> failed | canceled | expired

Reading asset:   queued -> validating -> publishing -> indexing -> ready
                                         -> failed
Audiobook asset:                     publishing -> indexing -> ready
                                         -> failed
ready|failed -> removing -> removed
```

Audiobook package validation happens while the session is `finalizing`, before its fingerprint and canonical asset are known; a new audiobook asset therefore starts at `publishing`. The public session response projects `finalizing`/`publishing` as **checking** and, once linked, follows the asset’s public state. Do not duplicate the asset state machine in session rows.

### 3.4 Preserve the current Reading path

- Keep `POST /api/content/uploads` and current Reading client behavior compatible.
- Reading remains one-shot multipart with its existing 256 MiB setting.
- Reading assets keep their current raw-file SHA-256 identities and storage layout.
- Refactor through the adapter seam with regression tests before adding audiobook behavior.

---

## 4. Audiobook Package Contract

### 4.1 Accepted logical inputs

| Input                          | Client support     | Logical result                               |
| ------------------------------ | ------------------ | -------------------------------------------- |
| `.mp3`, `.m4a`, `.m4b`, `.wav` | Web/Desktop/Mobile | One audiobook                                |
| `.zip`                         | Web/Desktop/Mobile | One audiobook containing all accepted tracks |
| Selected folder                | Web/Desktop        | One audiobook containing all accepted tracks |
| Multiple loose audio files     | Web/Desktop/Mobile | One audiobook per selected file              |

A ZIP inside a selected folder, nested archive, playlist URL, remote URL, or arbitrary manifest URL is not recursively imported.

### 4.2 Path normalization and track ordering

For ZIP/folder equivalence:

1. Convert separators to `/` and Unicode-normalize path components to NFC.
2. Reject absolute paths, drive prefixes, empty/`.`/`..` components, control characters, NUL, symlinks, duplicate normalized paths, and case-fold collisions.
3. Strip one common top-level wrapper directory when every accepted entry shares it.
4. Ignore known OS junk and unrelated non-media files, while still counting them against archive entry/expanded-byte safety limits.
5. Fail clearly when an unsupported audio-like file is present; do not silently omit an OGG/FLAC/Opus/AAX track.
6. Sort audio paths using a deterministic, locale-independent natural comparator over all normalized components.
7. For each sorted M4A/M4B file, expand a valid embedded chapter table in its declared order. An invalid chapter table is ignored and the otherwise valid file becomes one track.

### 4.3 Sidecar matching

- A subtitle matches an audio file only when normalized relative directory and stem match.
- At most one uploaded subtitle is accepted per audio file. Multiple competing subtitle formats or an unmatched subtitle fail with a stable actionable error.
- Subtitle files must be bounded UTF-8 text (BOM allowed), parse successfully, and contain finite nonnegative timings.
- A standalone cover must be a supported image at the normalized package root. If there is one root image, use it; if there are several, exactly one conventional `cover.*` name may disambiguate them, otherwise fail as ambiguous.
- Nested and non-selected images are ignored and not published.
- `metadata.json` is recognized only at the normalized package root and has a small fixed byte limit.

### 4.4 Metadata precedence

Book metadata uses this conservative precedence:

1. validated fields from root `metadata.json`;
2. consistent bounded embedded tags from accepted tracks;
3. sanitized selected file/folder/ZIP stem;
4. stable backend “Untitled audiobook” fallback.

Track/chapter labels use validated embedded labels, then sanitized relative-path stems, then a stable backend `Track N`/`Chapter N` label.

Metadata never determines package grouping or order. The generated managed manifest contains only sanitized public fields and backend-owned paths/IDs.

### 4.5 Actual media validation

Run package inspection in a fresh bounded worker process, outside database sessions.

- MP3: require a parseable MPEG Layer III stream; ID3 alone is not sufficient.
- M4A/M4B: require an ISO BMFF audio track using AAC-LC for the V1 baseline. Add HE-AAC only if fixture playback passes every targeted Chromium/Electron, Android, and iOS runtime. Reject ALAC, protected sample entries, video-only files, unknown codecs, and malformed atom bounds.
- WAV: require RIFF/WAVE with supported integer PCM or PCM extensible subtype. Reject float, ADPCM, compressed WAV codecs, malformed chunks, and unreasonable channel/sample metadata.
- Extension, signature, parsed container, and codec must agree.
- Require at least one accepted audio track. One invalid or unsupported audio-like member fails the whole package; there is no partial-book publication.
- Probe duration and require finite positive playable audio.
- Validate embedded images with Pillow under pixel/byte/dimension bounds before extracting one cover.
- Bound tag sizes, file count, track count, archive entries, per-entry size, total expanded bytes, compression ratio, process RSS, and wall time.
- Reject encrypted ZIP entries, traversal, symlinks, sparse/path tricks, and decompression bombs before extraction.
- Do not invoke FFmpeg and do not transcode.

Use small code constants for secondary safety bounds unless operators demonstrably need to tune them. The only primary operator-facing audiobook size limit is 2 GiB.

### 4.6 Canonical package fingerprint

Use a documented versioned fingerprint, not the uploaded ZIP bytes:

- domain marker: `lumoralingo:audiobook-package:v1`;
- all accepted source entries after wrapper stripping and path normalization;
- deterministic sort by normalized path;
- unambiguous length framing for path and content;
- exact accepted file bytes.

Included entries are audio, matched subtitles, the accepted root cover, and accepted root `metadata.json`. Ignored junk, ZIP metadata/compression, mtimes, generated manifest files, and generated transcripts are excluded.

Store the resulting lowercase SHA-256 in the existing `sha256` column. Prefixing the hash input with the audiobook domain marker keeps it semantically separate from existing raw Reading hashes while retaining the existing uniqueness constraint.

---

## 5. Persistence Changes

### 5.1 Extend `content_upload_assets`

Add:

- `content_kind`: non-null `reading|audiobook`, default/server default `reading` for existing rows;
- index `(content_kind, status, updated_at)` for recovery.

Keep `sha256` and its current unique constraint. For Reading it remains the raw file digest; for Audiobook it is the domain-separated package fingerprint.

For audiobook assets:

- `format = "audiobook"`;
- `media_type = "application/vnd.lumoralingo.audiobook+json"`;
- `size_bytes` is the total accepted logical source bytes, not ZIP compressed size;
- `storage_rel_path` points to the backend-generated managed manifest;
- `public_title` is the sanitized book title;
- `source_item_id` points to the managed audiobook `SourceItem` when indexed.

Add `content_kind` to API responses so clients can target refreshes and copy correctly.

### 5.2 Add `content_upload_sessions`

One row per resumable logical import:

- `id`: UUID string primary key;
- `user_id`: owner, supporting normal and `local:<profile>` identities;
- `content_kind`: `audiobook` in this release;
- `input_kind`: `file|zip|folder`;
- `original_name`: private bounded basename/folder label;
- `status`: `receiving|finalizing|linked|failed|canceled|expired`;
- `total_size_bytes`, `received_size_bytes`, `file_count`;
- `claim_id`: nullable FK to `content_upload_claims.id`, `ON DELETE SET NULL`;
- `error_code`, `error_retryable`;
- `expires_at`, `created_at`, `updated_at` as UTC-aware instants.

`expires_at` advances only after a successfully committed chunk while status is `receiving`.

### 5.3 Add `content_upload_session_files`

One row per client-transferred file:

- `id`: UUID string primary key and opaque route identifier;
- `session_id`: FK with cascade delete;
- `ordinal`: client-manifest order, used only to map/reselect files;
- `relative_path`: private normalized logical path;
- `size_bytes`, `received_size_bytes`;
- timestamps;
- unique `(session_id, ordinal)` and `(session_id, relative_path)`;
- checks that sizes are nonnegative and received bytes never exceed declared bytes.

The filesystem path is derived from trusted IDs and is not stored from client input.

### 5.4 Migration requirements

- Add an additive Alembic revision from current head `b8e1f4c6a920`.
- Add Desktop Local SQLite revision 8 with explicit existing-column/table handling.
- Preserve all existing asset/claim rows as `content_kind="reading"`.
- Test fresh creation, upgrade, reopen/idempotence, ledger order, constraints, foreign keys, and downgrade/upgrade mechanics.
- Production migration rehearsal must verify unchanged counts and identities for existing uploads, sources, units, progress, notes, and users.

---

## 6. Resumable HTTP Contract

Keep the existing one-shot endpoint. Add authenticated session routes under `/api/content/uploads/sessions`, registered before the dynamic `/{upload_id}` route.

### 6.1 Create

```http
POST /api/content/uploads/sessions
Content-Type: application/json

{
  "content_kind": "audiobook",
  "input_kind": "file|zip|folder",
  "name": "private display name",
  "files": [
    { "relative_path": "Disc 1/01 Intro.mp3", "size_bytes": 123456 }
  ]
}
```

Response `201` contains:

- session ID and status;
- total/received bytes;
- expiry;
- backend-selected `max_chunk_bytes`;
- each opaque file ID, relative path, size, and committed offset.

Validate the whole manifest before creating files. Enforce bounded path lengths/file count and the 2 GiB received-byte limit. Session creation consumes one start in the existing per-user hourly rate limiter.

### 6.2 Discover and inspect

```http
GET /api/content/uploads/sessions?active=true&limit=<bounded>
GET /api/content/uploads/sessions/{session_id}
```

Only the owner may read a session; other users receive `404`. The active list is the restart/reattachment source of truth, so V1 does not need a second durable client-side upload database.

Once linked, the response includes/projectively embeds the existing claim/upload result. Terminal upload history remains owned by `GET /api/content/uploads`.

### 6.3 Append a chunk

```http
PATCH /api/content/uploads/sessions/{session_id}/files/{file_id}
Content-Type: application/offset+octet-stream
Upload-Offset: <committed byte offset>
Content-Length: <bounded chunk size>
```

Response `200` returns JSON with the new committed file offset and session byte totals. It may mirror `Upload-Offset` as a convenience, but clients do not depend on reading a custom response header.

Rules:

1. Require an exact current offset; return `409` with a safe `expected_offset` field on mismatch.
2. Receive one bounded chunk into an owned temporary file without a database session.
3. Under a per-session/file mutation fence, re-read state in a short transaction.
4. Append and `fsync` outside the transaction.
5. Commit the new offset with an optimistic condition in a short transaction.
6. If commit fails, truncate back to the previous durable offset.
7. On restart, truncate any file bytes beyond the durable database offset.
8. A partial/aborted HTTP body never advances the offset.

The supported deployment remains one App process. Conditional database offsets and atomic local-file operations protect retries; distributed multi-replica upload coordination is a non-goal.

### 6.4 Complete

```http
POST /api/content/uploads/sessions/{session_id}/complete
```

- Require every file offset to equal its declared size.
- Transition durably to `finalizing` and return `202`.
- Validate/canonicalize outside a database session.
- Compute the package fingerprint, then in one short transaction insert/load the canonical asset, create/load the caller’s claim, and link the session.
- A ready duplicate returns the existing claim/result without republishing.
- A processing duplicate follows the existing asset.
- A retryable failed asset follows the current explicit re-upload retry policy; a non-retryable failed fingerprint returns its stable failure.
- A removed fingerprint remains tombstoned and is not resurrected.
- Only the exact fingerprint/claim unique races are recovered; unrelated database errors propagate.
- Repeated completion calls are idempotent.

### 6.5 Pause, resume, and cancel

- **Pause** is client-side: stop scheduling chunks and abort only the in-flight request. Committed offsets remain.
- **Resume** reads authoritative offsets and continues from them.
- **Cancel** calls `DELETE /api/content/uploads/sessions/{session_id}` while the session is `receiving`; the server marks it canceled before deleting staging bytes.
- After completion begins, the UI replaces Cancel with Dismiss. A normal uploader cannot undo a shared/deduplicated asset; ready asset removal remains admin/local-operator only.
- Account/backend switching aborts local requests but does not cancel server sessions.

### 6.6 Expiry and recovery

A startup and periodic recovery task:

- marks overdue `receiving` sessions expired and deletes their staging directories;
- reconciles physical lengths to durable offsets for live sessions;
- retries idempotent `finalizing` work;
- hands linked assets to existing domain-aware asset recovery;
- removes unowned stale chunk/work files;
- isolates per-session failures so one bad package cannot fail startup.

Canceled/expired/terminal session rows may remain as small audit/status records in V1; only their bytes require immediate cleanup.

### 6.7 Stable error additions

Add safe codes under the existing `content_upload.*` namespace, including:

```text
content_upload.session_not_found
content_upload.session_expired
content_upload.session_not_receiving
content_upload.offset_mismatch
content_upload.incomplete_transfer
content_upload.unsupported_audio_format
content_upload.audio_format_mismatch
content_upload.invalid_audio
content_upload.protected_audio
content_upload.invalid_audiobook_package
content_upload.unsafe_archive
content_upload.ambiguous_cover
content_upload.unmatched_subtitle
content_upload.invalid_metadata
content_upload.too_many_files
```

Continue using safe domain fallbacks on clients. Never render backend/native `detail`, parser messages, paths, or URLs.

---

## 7. Filesystem and Publication Contract

Extend `ContentResourcePaths` with a managed audiobook root while keeping all storage under `CONTENT_ROOT`:

```text
CONTENT_ROOT/
├── library/
│   ├── books/managed-uploads/                 # existing Reading
│   └── audiobooks/
│       ├── <operator-owned book dirs>/        # existing behavior
│       └── managed-uploads/
│           └── <asset-id prefix>/<asset-id>/
│               ├── manifest.json
│               ├── media/000001.mp3
│               ├── source-subtitles/000001.vtt
│               ├── cover/cover.jpg
│               └── derived/transcripts/000001.srt
└── staging/content-uploads/
    ├── sessions/<session-id>/files/<file-id>.part
    ├── work/<session-or-asset-id>.tmp/
    └── removed/<asset-id>/
```

Rules:

1. Never use an untrusted filename as a physical path.
2. Store normalized client relative paths only as private session metadata and generated manifest labels.
3. Publish canonical ordinal filenames so current filesystem ordering cannot alter track order.
4. `manifest.json` is backend-generated, versioned, bounded, and authoritative for managed books. It records sanitized metadata, exact track order, chapter ranges, source subtitle/cover mapping, codec facts, and the internal fingerprint version.
5. The public managed book ID is derived from the asset UUID (for example `managed-<uuid>`), not the content hash. It maps deterministically to the managed directory.
6. Uploaded ZIP bytes and unsafe/raw uploaded `metadata.json` are discarded after successful canonical publication.
7. Generated transcripts live only under `derived/` and are excluded from the canonical fingerprint.
8. Check free space before session creation/chunks and before extraction/publication. Peak-space admission must account for remaining staged input plus bounded extraction/work space, not only the final asset.
9. Atomically rename a complete work directory into the final managed root. Catalog reads must never observe a partial package.
10. On concurrent dedupe, only the canonical asset publishes; losing work directories are deleted.
11. All resolve/quarantine/delete operations prove the path remains inside their owned roots.

---

## 8. Audiobook Provider, Index, and Transcription Changes

### 8.1 Split trusted operator and managed-package behavior

Keep one `AudiobookProvider` public interface, but give it two internal repository paths:

- **operator repository:** preserves current immediate-directory behavior and existing formats, including OGG and permissive operator `metadata.json`;
- **managed repository:** resolves only backend-generated managed IDs/manifests and never trusts uploaded paths or arbitrary metadata.

Managed manifests, not directory glob order, determine tracks, labels, chapters, subtitles, covers, and media types.

A malformed managed manifest is skipped/fails closed with a structured diagnostic; it must not prevent operator books or other managed books from loading.

### 8.2 Indexing and ready visibility

Use `refresh_content_index(scope="audiobook", wait=True, reason="content_upload")`.

For a managed item:

- item ID/book ID is the stable `managed-<asset UUID>`;
- `SourceItem.checksum` is the package fingerprint;
- `detail_json` contains sanitized public metadata plus only non-sensitive provenance such as `ingest_origin="user_upload"`, manifest version, track count, and index status;
- `canonical_id` from uploaded data is always absent;
- a new item and its units start `processing` and are excluded from ordinary catalog/source/bundle reads;
- the indexer may privately process `processing` managed items;
- the upload module verifies manifest identity, checksum, source mapping, expected track/unit count, and final files;
- one short transaction activates the item/units and marks the asset ready;
- periodic scans preserve active status for unchanged ready assets and do not expose failed/orphan packages.

A book is ready even with no subtitles. Transcript capability/status accurately reports `none` until a sidecar or generated transcript exists.

### 8.3 Derived transcription output

Refine `AudiobookTranscriptionTarget` so the output path is explicit:

- operator books keep the current adjacent same-stem SRT behavior;
- managed books write to `derived/transcripts/<ordinal>.srt`;
- generated SRT takes precedence over an uploaded VTT/LRC/SRT at read time;
- Force replaces only the generated artifact, never uploaded source sidecars;
- transcript generation does not rewrite `manifest.json`, the asset fingerprint, or edition identity.

Retain existing durable transcription jobs and no-auto-transcription behavior.

### 8.4 Scoped refresh and invalidation

Completion/removal events carry `content_kind`/affected collection. Refresh only:

- audiobook catalog and player/source projections;
- `builtin:audiobook:local` summaries;
- relevant continue/current-activity projections if already subscribed.

Do not invalidate Reading or unrelated client caches for an audiobook import.

---

## 9. Authentication and Media Delivery

### 9.1 Catalog/bundle authorization

Managed uploads are shared with authenticated users, not public:

- unauthenticated audiobook catalog calls return operator-managed books only;
- authenticated catalog calls return operator books plus ready managed books;
- mixed public/authenticated responses use auth-aware private cache headers so an operator-only response cannot be reused as an authenticated variant (or vice versa);
- bundle/tracks/transcription requests for a managed ID require authentication and a ready asset;
- an unready, failed, removed, foreign, or malformed managed ID returns `404` rather than revealing state;
- operator-managed routes keep their current local behavior.

Use optional auth for mixed catalog routes, then make an explicit managed-ID decision. Do not make the Desktop loopback probe send account credentials.

### 9.2 Live media access

Player core must continue persisting only canonical credential-free routes. Add a live, no-store endpoint such as:

```http
GET /api/content/audiobook/{book_id}/media-access?track=<n>
```

For a ready managed book it returns a short-lived, narrowly scoped audio URL (and cover URL when present). The signed media token is bound to book, track/purpose, and expiry; it is not an account access token and contains no user identifier, uploaded metadata, or path. Use the existing Podcast media-token pattern or extract a small shared signing helper without changing Podcast behavior.

For operator books the same endpoint may return the existing canonical unauthenticated URL, letting clients use one live playback flow.

Requirements:

- use a 12-hour default so native players can issue later Range requests during long playback;
- mark token responses `Cache-Control: no-store` and never persist them in client read caches;
- redact token query values from logs/diagnostics;
- authorize every managed GET/HEAD/cover request with a valid scoped token or normal request auth;
- re-check that the asset is ready on each request, so admin removal invalidates access even before token expiry;
- close database sessions before `FileResponse` streaming;
- preserve HEAD, Range, `206`, content type, content length, and seek behavior;
- refresh a token after expiry/auth failure without discarding cached transcript/player core.

### 9.3 Desktop local plane

- The unauthenticated loopback catalog excludes `managed-uploads`.
- The authenticated active-backend catalog includes ready managed uploads.
- When loopback is also the active backend, Web prefers the authenticated catalog and uses unauthenticated loopback only as a fallback; it must not let the local result mask managed books.
- When the active account points elsewhere, continue merging that backend’s authenticated managed books with independent loopback operator books using existing origin rules.
- Uploaded metadata cannot set `canonical_id`, so it cannot force a cross-plane merge.

---

## 10. Client Implementation

### 10.1 Shared API package

Extend `packages/api/src/endpoints/contentUploads.ts` with typed session operations using `authFetch` and runtime guards:

- create/list/get session;
- upload one bounded binary chunk;
- complete/cancel;
- poll/follow the linked claim;
- classify supported Reading versus Audiobook inputs;
- expose server-provided max chunk size and authoritative offsets.

Do not use a second ad-hoc fetch/auth implementation. Abort on account/backend runtime changes and treat late responses as obsolete.

Add a live audiobook media-access call to `packages/api/src/endpoints/audiobook.ts`; do not persist its signed URLs.

### 10.2 Shared queue/view model

Evolve the current sequential queue rather than add a second competing global queue.

Each logical item carries:

- content kind and input kind;
- private display name;
- total and committed bytes;
- phase (`waiting`, `uploading`, `paused`, `checking`, `indexing`, terminal);
- server session/claim references;
- retryability and safe failure category.

Actions:

- enqueue direct files/ZIP/folder package;
- pause/resume active audiobook transfer;
- cancel a receiving session;
- retry safe failures;
- reattach active server sessions;
- clear/dismiss settled UI.

Keep one logical import active per client. The backend’s process-local transfer guard still applies per active chunk/finalization request; do not hold a semaphore for a paused 12-hour session.

On app startup/account activation, call the bounded active-session list. The client does not persist raw bytes or file handles. If source access is gone, show **Reselect to continue** and compare the selected manifest (paths/sizes and platform metadata where available) before resuming; a mismatch requires restarting that file/session rather than silently combining sources.

### 10.3 Web/Desktop

Update the existing global `ContentUploadExperience`:

- accept Reading extensions plus `.mp3,.m4a,.m4b,.wav,.zip`;
- classify each loose file; ZIP is an audiobook package in this release;
- preserve separate-book behavior for multiple loose audio files;
- use `File.slice()` for bounded chunks;
- show committed bytes/percentage and pause/resume/cancel controls;
- show checking/indexing as indeterminate non-transfer phases;
- recover server sessions and prompt for source reselection after reload.

Update `AudiobookLibraryView`:

- **Add file** opens the same audio/ZIP path;
- **Add folder** uses Chromium-supported directory selection (`webkitdirectory`) and folder drag traversal where available;
- hide/disable Add folder when the capability is unavailable and point users to ZIP instead;
- expose actions in empty and populated states without adding a review flow.

Do not client-side ZIP a folder or load a large source fully into memory.

### 10.4 Mobile

Update `MobileContentUploadProvider` and the Audiobook library:

- DocumentPicker accepts direct audio and ZIP in addition to existing Reading formats;
- Audiobook library has **Add file**, not folder;
- use bounded positioned reads from pinned `expo-file-system`; if `expo/fetch` is required for native file bodies, extend the shared authenticated request boundary so base URL, token, cancellation, and runtime guards remain centralized—never base64 or materialize a 2 GiB file in JS memory;
- avoid unconditional `copyToCacheDirectory: true` for large audiobook media; copy only when the selected URI cannot be read reliably, with a free-space check and cleanup;
- pause between chunks and abort only the in-flight chunk;
- after restart, rediscover the session and ask for reselection when the URI grant/source is unavailable;
- keep progress visuals in RN `StyleSheet` with explicit `rgba(...)` where parity rules require it.

Update both legacy and unified audiobook players to obtain a live media-access URL before constructing an `expo-audio` source. A cached core remains usable while a token is refreshed.

### 10.5 Copy, accessibility, and Storybook

Update all 15 production locale catalogs under `packages/i18n/src/locales/*/{sources,content}.json`. Required concepts include:

- accepted audiobook formats;
- one-file versus ZIP/folder grouping;
- uploading bytes/percentage;
- paused/resuming;
- checking/adding to library;
- reselect to continue;
- expired/canceled;
- safe format/package/storage failures.

Add/update Web and Mobile production-component stories for idle, uploading, paused, checking, ready, reselect, expired, and failed states. Verify Arabic RTL, logical layout properties, keyboard/focus operation, progressbar semantics, and restrained live-region announcements.

---

## 11. Configuration, Capacity, and Operations

Add only the operator-facing settings needed for the agreed contract:

```env
CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES=2147483648
CONTENT_UPLOAD_SESSION_TTL_SECONDS=43200
AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES=720
```

Keep existing settings for enablement, concurrent admission, hourly starts, free-space reserve, and stale work cleanup.

Operational rules:

- validate settings at startup;
- return the internal chunk maximum from session creation instead of making it another deployment setting;
- count received bytes, total declared ZIP expansion (including ignored entries), and accepted logical bytes against the 2 GiB limit;
- check peak staging/extraction capacity while preserving `CONTENT_UPLOAD_MIN_FREE_BYTES`;
- Gateway’s current 600 MiB request limit does not need to grow because each chunk is small;
- admission/rate counters remain per App process for the supported single-App runtime;
- ready assets have no per-user byte/count quota in this release;
- document the accepted risk: a user can retain multiple 2 GiB unique books until an admin removes them, while the free-space reserve only prevents exhausting the host volume;
- expire abandoned sessions to bound temporary storage;
- add settings to root and Self-host env templates and bump `deploy/self-host/runtime-version` because installed runtime configuration changes;
- recreating App is required after Self-host env changes.

Backup guidance remains explicit:

- SQL/Desktop backups do not include audiobook bytes;
- coordinated snapshots must include database state and `CONTENT_ROOT/library/audiobooks/managed-uploads`;
- restoring only one side fails closed during recovery;
- post-restore verification checks manifests, fingerprints, source-item mappings, tracks, and sampled authenticated Range playback.

---

## 12. Security, Privacy, and Observability

### 12.1 Security invariants

- Treat names, paths, MIME types, ZIP metadata, tags, subtitles, images, and JSON as untrusted.
- Validate media in a bounded subprocess and archives before extraction.
- Never cross an external/file/CPU wait with a pooled database session.
- Never share one `AsyncSession` across concurrent work.
- Do not expose staged/final absolute paths, fingerprints, other uploader identities, or raw validation errors.
- Do not add an original ZIP/audio download endpoint.
- Keep failed/unready managed packages out of all ordinary catalog/bundle/media reads.
- Scope cancellation/status routes to the session owner and return `404` to others.
- Scope removal to admin/local operator and managed assets only.

### 12.2 Structured events

Emit bounded events for:

- session created/chunk committed/paused by disconnect/completed/canceled/expired;
- package validation outcome and detected canonical format mix;
- duplicate reuse;
- publication/index/recovery/removal outcome;
- media-access authorization failure category.

Allowed fields include stable event/error code, content kind, input kind, byte-size bucket, file/track-count bucket, phase, duration, and reused boolean.

Never log original/relative filenames, title/author/narrator, path, fingerprint, user ID, subtitle/tag text, token, request body, parser message, or authorization data.

---

## 13. Implementation Milestones

### Milestone 0 — Baseline and fixtures

Read the current playbooks listed in section 2 plus backend/frontend-mobile testing and post-change verification.

Actions:

- run focused current content-upload, audiobook provider/indexer/router/transcription, client queue, Web library, and Mobile library tests;
- add tiny licensed/synthetic MP3, AAC M4A/M4B, PCM WAV, protected/mislabeled media, ZIP, chapter, subtitle, metadata, and cover fixtures without committing large binaries;
- record pre-existing failures before edits.

### Milestone 1 — Adapter seam without behavior change

Primary files:

- `app/services/content/upload/module.py`
- `app/services/content/upload/store.py`
- `app/services/content/upload/validation.py`
- new focused adapter/protocol modules under `app/services/content/upload/`
- existing content-upload tests

Acceptance:

- current EPUB/PDF/MOBI/AZW/AZW3 workflows, dedupe, recovery, and removal are unchanged;
- Reading refresh remains scoped to `reading`;
- lifecycle/recovery/removal dispatch through the Reading adapter;
- pool-size-one session-boundary tests still pass.

### Milestone 2 — Schema, settings, and resource paths

Primary files:

- `app/models/content/content_upload_orm.py`
- `app/models/content/content_upload_schemas.py`
- `app/models/orm/__init__.py`
- `app/config.py`
- `app/services/content/core/resource_paths.py`
- new Alembic revision
- `app/db/local_schema.py`
- focused migration/config/path tests

Acceptance:

- existing rows become Reading assets;
- session/file constraints match logically in PostgreSQL and SQLite;
- all paths derive from `CONTENT_ROOT`;
- invalid limits/TTL fail startup.

### Milestone 3 — Resumable intake and recovery

Primary files:

- `app/services/content/upload/module.py`
- `app/services/content/upload/store.py`
- `app/api/routers/content_interfaces/content_uploads.py`
- `app/app_factory.py`
- new resumable-session tests

Acceptance:

- create/chunk/get/list/complete/cancel are authenticated and ownership-safe;
- offsets survive request retry and process restart;
- aborted chunks do not advance progress;
- pause/resume/cancel semantics match section 6;
- 12-hour expiry cleans bytes;
- no DB connection is held while request/file bytes move.

### Milestone 4 — Audiobook validation and canonical publication

Primary files:

- new audiobook upload adapter/validator modules under `app/services/content/upload/`
- managed audiobook filesystem adapter in `store.py` or one focused sibling module
- validation/store tests

Acceptance:

- direct/ZIP/folder package forms canonicalize correctly;
- differently compressed ZIP and folder forms dedupe;
- natural order and valid embedded chapters are deterministic;
- accepted metadata/cover/subtitles are sanitized and mapped;
- OGG/FLAC/Opus/AA/AAX/ALAC/protected/corrupt/mismatched/unsafe packages fail closed;
- no transcode or FFmpeg dependency;
- publication is atomic and excludes original ZIP/ignored files.

### Milestone 5 — Managed provider, index, and transcription artifacts

Primary files:

- `app/services/content_providers/audiobook_provider.py`
- `app/services/content/audiobook/audiobook_content_indexer.py`
- `app/services/content/source_item_refresh.py`
- `app/services/content/audiobook/audiobook_subtitles.py`
- `app/services/content/audiobook/audiobook_transcription_service.py` as needed
- focused provider/index/recovery/transcription tests

Acceptance:

- operator content behavior remains compatible;
- managed manifests are authoritative;
- processing/failed items are invisible;
- ready invariant activates the exact item/units;
- no-transcript books play casually;
- generated transcripts remain derived and do not change fingerprint/edition.

### Milestone 6 — Managed authorization and playback

Primary files:

- `app/api/routers/content_interfaces/audiobook.py`
- `app/api/routers/content_interfaces/content_player.py`
- focused managed-audiobook authorization/media-token service
- audiobook route/player/cache tests

Acceptance:

- anonymous users see/play operator books only;
- signed-in users see ready managed books;
- managed bundle/tracks/cover/audio fail closed without authorization;
- live scoped URLs support HEAD/Range/seek and survive normal long playback;
- removed assets stop serving despite an unexpired token;
- no DB session remains open during streaming;
- player core/cache never persists media credentials.

### Milestone 7 — Shared API and queue

Primary files:

- `packages/api/src/endpoints/contentUploads.ts`
- `packages/api/src/endpoints/audiobook.ts`
- `packages/shared/src/utils/contentUploadQueue.ts`
- client cache/mutation invalidation resources
- generated API declarations and focused TypeScript tests

Acceptance:

- runtime/account switching fences every request;
- queue reports committed bytes and honest processing phases;
- pause/resume/cancel/retry/reattach work without a second durable client database;
- audiobook completion refreshes only affected collections;
- signed playback URLs remain live-only.

### Milestone 8 — Web/Desktop surfaces

Primary files:

- `apps/web/src/features/content-upload/ContentUploadExperience.tsx`
- `apps/web/src/views/audiobook/AudiobookLibraryView.tsx`
- `apps/web/src/views/audiobook/useAudiobookLibraryReadModel.ts`
- `apps/web/src/api/audiobook.ts`
- `apps/web/src/api/audiobookLocalContent.ts`
- `apps/web/src/views/audiobook/AudiobookPlayerView.tsx`
- `apps/web/src/views/player/useUnifiedPlayerBundle.ts`
- `apps/web/src/components/content/renderers/AudioContentRenderer.tsx` as needed for the live URL seam
- Web stories and behavior tests

Acceptance:

- global direct-audio/ZIP selection and drop work;
- Audiobook Add file/Add folder use the same queue;
- folders stream file-by-file without client ZIP/memory aggregation;
- shared-loopback catalog logic includes authenticated managed books;
- reload recovery/reselection and all progress controls are usable and accessible.

### Milestone 9 — Mobile surfaces

Primary files:

- `apps/mobile/src/features/content-upload/MobileContentUploadProvider.tsx`
- `apps/mobile/src/features/content-upload/MobileContentUploadProgressBubble.tsx`
- `apps/mobile/src/lib/contentUploads.ts`
- `apps/mobile/src/features/audiobook/screens/AudiobookLibraryScreen.tsx`
- `apps/mobile/src/features/audiobook/screens/AudiobookLibraryParts.tsx`
- `apps/mobile/app/audiobook/[bookId].tsx`
- `apps/mobile/src/features/player/useUnifiedPlayerContent.ts`
- live playback URL helpers
- Mobile stories and tests

Acceptance:

- direct audio/ZIP selection works with bounded reads and no mandatory duplicate 2 GiB cache copy;
- pause/resume/cancel and reselect recovery work;
- no folder action appears;
- live scoped playback works through `expo-audio`;
- Android/iOS fixture playback covers MP3, accepted AAC M4A/M4B, and PCM WAV.

### Milestone 10 — Contracts, docs, and deployment

Actions/files:

- run `pnpm turbo gen:types` and commit generated declarations;
- update all production locale catalogs and equality/shape tests;
- update Web/Mobile production stories;
- update `.env.example` and `deploy/self-host/.env.example`;
- bump `deploy/self-host/runtime-version`;
- update `docs/playbooks/content-upload.md`, `audiobook-system.md`, `content-source-subscriptions-v1.md`, `environment-configuration.md`, and `self-host-release.md`;
- update concise `AGENTS.md` pointers only if ownership contracts changed;
- add Self-host template/runtime contract tests.

---

## 14. Verification Gates and Definition of Done

### Focused backend

Run the existing upload and audiobook suites plus new session/package/auth tests. At minimum cover:

- direct MP3/M4A/M4B/WAV acceptance;
- rejected OGG/FLAC/Opus/AA/AAX/ALAC/DRM/mismatch/corruption;
- ZIP traversal, symlink, encryption, duplicate/case collision, entry/ratio/expanded-size bounds;
- folder/ZIP fingerprint convergence and changed-edition separation;
- natural multi-disc ordering and embedded chapters;
- metadata/cover/subtitle sanitization;
- chunk retry, mismatch, disconnect, cancel, expiry, restart, and finalization recovery;
- same-user/second-user dedupe and unique-race handling;
- processing invisibility, ready publication, admin removal/tombstone;
- authenticated managed catalog/bundle/audio/cover and anonymous operator compatibility;
- Range/HEAD/media-token expiry/removal;
- pool-size-one proof for transfer, validation, publication, index wait, and streaming boundaries.

Commands should use actual implementation-time filenames, followed by:

```powershell
uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -n auto --maxprocesses=4 --dist=loadfile
uv run pytest tests/integration -m integration -v
uv run alembic upgrade head
```

Run the repository migration round-trip gate against a disposable database and rehearse the exact production revision interval before release.

### Frontend/mobile/shared

```powershell
pnpm --filter @lumoralingo/api typecheck
pnpm exec tsc -p packages/shared/tsconfig.json --noEmit
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/mobile typecheck
pnpm check:api-types
pnpm test:ci
pnpm test:desktop:smoke
pnpm test:desktop:e2e
```

Add focused behavior coverage for:

- global classification and separate loose-book behavior;
- Web folder manifest/path ordering;
- byte progress and phase transitions;
- pause/resume/cancel/reselect/account switch;
- scoped cache refresh;
- Desktop same-backend authenticated catalog preference;
- Mobile bounded file reads and picker options;
- live token refresh without persisted credentials;
- all production locale key parity and Arabic RTL stories.

Perform targeted Chromium, packaged Desktop, Android, and iOS playback smoke tests with tiny accepted fixtures. A backend parser test alone is not proof of the promised cross-platform playback matrix. Run `./scripts/test.ps1 -Full` once over the final cross-platform change set.

### Final definition of done

The release is complete only when:

- existing Reading uploads are unchanged;
- every agreed direct/package shape imports through the correct clients;
- a 2 GiB-capable transfer is bounded, resumable, restart-safe, and never loaded wholly into application memory;
- folder/ZIP equivalents dedupe and changed packages create immutable editions;
- unready/failed/removed managed books never leak through catalog or media routes;
- ready books appear in `builtin:audiobook:local` for all authenticated users and play without a transcript;
- managed audio supports authenticated seek/Range playback without putting an account access token in a URL or durable cache;
- Desktop unauthenticated operator media still works and cannot see managed uploads;
- generated transcripts do not mutate source identity;
- cancellation, expiry, recovery, removal, and backup behavior are documented and tested;
- no durable quota system, transcode pipeline, review wizard, comic support, or unrelated storage abstraction has slipped into scope;
- matching backend, client, migration, Desktop, and mobile gates pass.

---

## 15. Explicit Non-Goals and References

### Non-goals

- Comic/CBZ/CBR/RAR upload.
- OGG, Opus, FLAC, AA, AAX, ALAC, video, playlist, URL, cloud-drive, or remote-feed import.
- Audio conversion, loudness normalization, silence splitting, retagging, or transcoding.
- Automatic transcription during import.
- Review/edit/merge/reorder wizard.
- Private per-user audiobook ACLs; ready uploads are shared with authenticated users.
- User byte/count quotas, billing, or a storage ledger.
- S3/R2/OSS/MinIO/CDN publication or multi-App-instance resumable coordination.
- Full Tus protocol implementation.
- Persisting raw source bytes/file handles in client state.
- Original upload download routes.
- Edition replacement or progress migration.
- Removing support for existing operator-managed OGG directories.
- Adding media payloads to ordinary SQL/Desktop recovery archives.

### Primary references consulted

- W3C Audiobooks: <https://www.w3.org/TR/audiobooks/>
- Apple Books import guidance: <https://support.apple.com/guide/books/import-books-audiobooks-or-pdfs-ibkseed72068/mac>
- Audiobookshelf directory structure: <https://audiobookshelf.org/docs/documentation/libraries/book-library/directory-structure>
- Audiobookshelf upload behavior: <https://audiobookshelf.org/docs/documentation/server-management/uploading>
- LibriVox whole-book ZIP/M4B example: <https://librivox.org/pride-and-prejudice-by-jane-austen/>
- BookPlayer supported import model: <https://github.com/TortugaPower/BookPlayer>
- Chromium media format support: <https://www.chromium.org/audio-video/>
- Android Media3 supported formats: <https://developer.android.com/media/media3/exoplayer/supported-formats>
- Apple audio format guidance: <https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/MultimediaPG/UsingAudio/UsingAudio.html>
