# Comic Content Protocol

This snapshot freezes the client-visible protocol for ZIP/CBZ, CBR/RAR, and image-page EPUB comics exposed through the unified content APIs. Backend internals may change archive paths, manifest caching, metadata extraction, and storage layout as long as this contract remains stable. OCR is an optional additive unified Content capability; it must not change the image-page protocol, expose archive paths, or replace page-based progress.

## Stable Identifiers

For manifest-backed Comic content, `ComicManifest` in
`app/services/content_providers/comic/types.py` owns the ordered page entries.
Clients consume the projected page references and treat `pages/{index}` as
opaque backend-owned assets; never reconstruct archive entry names.

- Stable source type: `comic`
- Stable source id: `comic:{item_id}:0`
- Stable unit index: `0`
- Stable asset path: `pages/{index}`
- Stable progress anchor: `{ kind: "page", index }`
- Primary page list: `bundle.metadata.page_refs`
- Compatibility page blocks: `bundle.blocks[type=image]`

Clients must treat `item_id`, `source_id`, and `pages/{index}` as backend-owned identifiers. Do not assume `item_id` equals the filename.

### Exact document identity

`metadata.document_revision` is the SHA256 of the complete archive bytes, not a
hash of its path/size/mtime. Manifest parsing, page decoding and cover generation
consume the existing shared, bounded immutable source snapshot. Snapshot paths
never become source IDs, titles, cache identities or client-visible URLs. The
archive's configured size limit (`COMIC_ARCHIVE_MAX_BYTES`, initially 2 GiB)
applies before hashing/copying; a concurrent replacement is rejected or remains
on the already verified old snapshot, never served as mixed bytes.

Manifest and generated-image keys include this revision. Callers may supply
`document_revision` on page asset and OCR reads; a mismatch is a reload-required
409, not an invitation to return the new page under the old URL. Completed OCR
results must retain the revision of their input image. Client persistent
manifest/OCR integrations are tracked separately in the implementation plan;
server identity support alone does not establish that they have shipped.

## Catalog

Endpoint:

```http
GET /api/content/catalog/comic
```

Required response fields:

```json
{
  "source_type": "comic",
  "items": [
    {
      "id": "comic-item-id",
      "filename": "local/or/scoped/name.cbz",
      "title": "Display Title",
      "page_count": 24
    }
  ]
}
```

Stable optional fields include `format`, `thumbnail_url`, `cover_asset_path`, and `metadata`. Clients may require only `id`, `filename`, `title`, and positive `page_count` for readable comic items. Invalid archives may appear with `page_count=0` and error metadata, but they must not be opened as units or bundles.

## Units

Endpoints:

```http
GET /api/content/units/comic/{item_id}
GET /api/content/units/comic/{item_id}/with-status
```

Required unit shape:

```json
{
  "source_type": "comic",
  "item_id": "comic-item-id",
  "title": "Display Title",
  "total_units": 1,
  "toc": [],
  "units": [
    {
      "index": 0,
      "title": "Display Title",
      "preview": "24 pages",
      "source_id": "comic:comic-item-id:0",
      "sentence_count": 0,
      "progress_total": 24,
      "content_profile": "image_pages",
      "progress_unit": "page"
    }
  ]
}
```

Clients must open the reader from `units[0].source_id`. `/with-status` may add progress fields later, but it must preserve unit identity and the same `source_id`.

## Bundle

Endpoint:

```http
GET /api/content/bundle?source_id=comic:{item_id}:0
```

Required top-level shape:

```json
{
  "id": "comic:comic-item-id:0",
  "source_type": "comic",
  "title": "Display Title",
  "full_text": "",
  "metadata": {
    "filename": "local/or/scoped/name.cbz",
    "content_profile": "image_pages",
    "progress_unit": "page",
    "page_count": 24,
    "capabilities": {
      "has_images": true,
      "has_text": false,
      "supports_sentence_study": false
    },
    "page_refs": []
  },
  "highlights": [],
  "study_highlights": [],
  "blocks": []
}
```

Required page ref shape:

```json
{
  "page_id": "comic:comic-item-id:0#p0",
  "index": 0,
  "source_id": "comic:comic-item-id:0",
  "kind": "archive_entry",
  "media_type": "image/jpeg",
  "asset_path": "pages/0"
}
```

Stable optional page ref fields are `locator`, `byte_size`, `width`, `height`, and `roles`. `locator` is backend/debug metadata only; clients must not depend on it.

Required image block shape:

```json
{
  "type": "image",
  "block_id": "p0",
  "anchor_id": "comic:comic-item-id:0#p0",
  "page_index": 0,
  "image_path": "pages/0",
  "alt": "Page 1"
}
```

Stable optional image block fields are `image_width`, `image_height`, and `caption`.

### Optional original-image delivery hints

Managed bundles may include sparse `metadata.image_delivery_urls` keyed by the
existing opaque `pages/{index}` values. URLs bind the actual SourceItem ID and
exact `document_revision`; they do not change page refs, block identity or OCR
inputs. Only JPEG/PNG/WebP originals whose transferred/decoded bytes each fit
2 MiB advertise this transport. Unadvertised/large images retain the existing
server asset route. Hinted responses preserve exact original bytes rather than
optional display-page optimization, with a distinct client descriptor.

Clients use shared authenticated negotiation and owned display leases, not raw
negotiated URLs or a second measurement/lightbox request. HEAD/304 still require
live access; ZIP originals retain whole-image, no-public-Range behavior. See
[S3 delivery profiles](s3-storage-foundation.md#optional-ticket-delivery-images-chapter-cores-and-pdf-bytes)
for authority, Worker and outstanding runtime qualification boundaries.

## Optional OCR Capability

The bundle describes the document, not the current account's access to OCR.
Use [Backend capabilities](api-client.md#backend-capabilities) for new scans and
the [Content OCR API](content-ocr-runtime.md#ownership) for status and results.

Page rules:

- Supported target kind is `page` only.
- Canonical target identity is the same stable source id plus a 0-based page index from `metadata.page_refs`.
- The page trigger is `manual_current_target`. Server whole-comic jobs use the separate
  `manual_item_batch` trigger and require `features.ocr.comic_item_jobs`.
- [Desktop device scans](content-ocr-runtime.md#desktop-contract) are explicit local actions. They use the same page identity and reader geometry. Whole-book device scans do not create server jobs. Local word lookup uses a linked dictionary and does not submit selection events to the server.
- OCR results may render an image overlay only when normalized geometry is trusted in original-image pixel coordinates.
- Region/line OCR must use a token chooser before dictionary lookup; direct word taps require provider-backed word geometry.
- OCR lookup logging starts only after an explicit token or phrase selection and uses the real Comic `source_type` / `source_id` provenance.

Exclusions:

- No direct word taps from estimated or recognizer-derived boxes.
- No client screenshot OCR under the Comic content target cache.
- No archive entry names, filesystem paths, or provider-local paths in OCR requests or responses.
- OCR does not advance Comic page progress or completion.

Rules:

- `metadata.page_refs.length` must equal `metadata.page_count`.
- `blocks` should contain one `image` block per page.
- `page_refs[index].asset_path` and the matching image block `image_path` should point to the same opaque asset path.
- Clients should prefer `metadata.page_refs` as the primary page list and use image blocks only for shared-renderer compatibility or defensive fallback.

## Assets

Endpoint:

```http
GET /api/content/asset?source_id=comic:{item_id}:0&path=pages/{index}
```

For desktop OCR of an admitted managed comic, include `original=true` and
`document_revision=sha256:<64 lowercase hex>` on this page request. Accept
only HTTP 200 with `X-Content-Original-Revision` equal to the requested
revision. An older server may ignore the flag and return an optimized page.
Reject responses missing this confirmation. The original stream uses a
verified page lease and private no-store delivery, without the display cache
key. Covers, unmanaged archives and arbitrary asset paths are excluded.
The helper accepts JPEG, PNG, WebP, GIF or BMP up to 50 MiB, 40 million pixels
and 65,535 pixels per dimension. A smaller configured page byte limit applies.

Rules:

- `path` must come from `page_ref.asset_path` or block `image_path`.
- Clients must not send archive entry names or local filesystem paths.
- Successful responses return raw image bytes with an image content type when known.
- Missing pages, unsafe paths, or invalid archives return controlled errors.
- Browser URL sinks must use centralized backend-origin helpers.
- Cached cover reads project their indexed metadata in a short database phase.
  The route closes that read session before reading thumbnail bytes in a worker
  thread; a disk-cache hit must not hold Local-Only's single writer or a remote
  pooled connection. Missing files continue through the authorized fallback.

Web consumption example:

```ts
import { resolveBackendResourceUrl } from "../utils/mediaUrl";

const imageUrl = resolveBackendResourceUrl(
  `/api/content/asset?source_id=${encodeURIComponent(sourceId)}&path=${encodeURIComponent(page.asset_path)}`,
);
```

Use the actual relative import path for the caller. Do not hardcode relative `/api/content/asset?...` strings directly in views or components.

### Managed import preparation

The shared import-time ZIP extent/decoder contract is documented in
[EPUB: import-qualified image members](content-protocol-epub.md#import-qualified-image-members).
It supports exact stored/deflate page mappings and bounded prepared-file fallback
for already-supported alternate ZIP codecs. `qualify` can record an unprepared
fallback without extracting it; only `prepare` verifies its standalone bytes.
An unprepared member is never an activatable page.

`content/comic/comic_import.py` now owns targeted candidate building, component
publication and item-locked index activation. The bounded candidate worker keeps
existing natural/spine ordering, metadata, IDs and opaque `pages/{index}` paths.
It validates ZIP directory/extent limits before metadata reads and rejects a
non-RAR container disguised as CBR/RAR (existing ZIP-under-CBR acceptance remains).
No source snapshot, library scan or expanded-page directory is needed here.

Authenticated HTTP intake uses the shared resumable session API with explicit
`content_kind="comic"`, `input_kind="file"` and one CBZ/CBR/ZIP/RAR/image-page EPUB.
`upload/comic_preparation.py` runs inside a supervised leased workspace. The
received input keeps its declared shared reservation until deletion; page scratch
and metadata have separate bounded workspace admission. A generation-fenced
transaction activates the complete maps, index and current private inclusions.
No scanned copy is published, and legacy scans cannot overwrite/deactivate managed
items. Received restart, fresh reimport and retirement/rebuild preserve stable
item/unit IDs; historical completion never revives a removed entry. See
[upload contract](content-upload.md#resumable-comic-and-audiobook-sessions).

Web/Desktop and Mobile Comic shelves now open their existing upload owner with
an explicit Comic destination. Generic EPUB/ZIP selection uses the shared
`useContentUploadSelection` chooser before enqueueing; no unresolved batch starts
implicitly. Comic ZIP/EPUB keeps `input_kind="file"` on creation and reselect.
The existing sequential queue handles pause/resume/cancel, refreshed committed
offsets and finalizing-session polling. Own-account batch completion refreshes
both Comic catalog and progress preview; retired pickers, drafts and notifications
cannot mutate the replacement account. Native picker/gesture, Electron and live
provider journeys remain separate qualification requirements.

Publication retains the source and a path-free durable directory. Qualified ZIP
pages reference original archive spans; alternate-codec ZIP and RAR pages are
prepared, verified, published and removed **one original page at a time**. RAR
uses the existing bounded 7-Zip subprocess owner, with literal selection
(`-spd --`), explicit UTF-8 technical listings, existing CRC validation,
size/time/output limits and no extraction paths derived from entry names. Native
backslash separators are normalized only at the RAR listing boundary before
absolute/traversal checks; ZIP path rules are unchanged. Separator aliases remain
ambiguous and are rejected, as are linked or encrypted selected entries. The
original cover aliases the same page bytes, not another original set. The admitted import worker also prepares small `cover-thumb` and
`cover-large` WebP derivatives through `content/core/cover_preparation.py`.
Their recipe, dimensions and digests bind the directory and shelf projection;
equal derivatives share one physical object. Unsupported/over-budget raster
work omits optional variants while preserving the original. File/publication
failures cannot activate dangling variants. Every required page and prepared
cover must have a verified receipt before the complete publication can activate.

SQLite/PostgreSQL with local/deterministic-S3 tests cover replay, rollback,
private inclusions/withdrawal, byte fidelity after removing preparation inputs,
partial failure, cancellation cleanup and last-reference retirement. Synthetic
RAR4 and stored RAR5 fixtures also exercise actual 7-Zip listing, literal
selection and CRC errors. RAR5 cases include multi-byte header/payload lengths
and nested Unicode names through the product listing and prepared-page routes;
this is not coverage of every RAR5 compression/encryption mode.
`managed_comic_read.py` now serves activated managed publications through the
existing bundle and image GET/HEAD endpoints. Each request resolves current
membership, exact unit/revision and typed maps before closing SQL. Metadata reads
one bounded directory; pages fetch only their qualified ZIP span or prepared
original, never an archive snapshot, central directory or full-source hash.
Bundles preserve page IDs/anchors/metadata and omit optional archive locators.

Decoded directory, image and transform memory share App admission and remain
reserved through response completion. OCR callers can request exact original
bytes (`original=True`); display uses existing optional optimization. If optional
page optimization cannot admit its pixel working set, the already-admitted
original remains available. Prepared cover GET/HEAD/conditional routes resolve
live SQL admission and exact object metadata, without reading the directory,
original page or pixels. HEAD/304 opens no provider body; GET streams only the
small derivative. Prepared managed Comic thumbnails and large covers use canonical
retained delivery bound to the indexed document revision; missing revision or
preparation keeps the legacy fallback. Delivery checks current membership,
publication and the canonical active unit before bytes or conditional responses.
Publication validators prevent stale renewal; same-document derivative changes
become visible on ordinary revalidation. Existing denial and no-store policies
remain unchanged.

If original-byte RAM admission is refused, HTTP page/original
cover delivery exits the failed model/byte lease and uses the bounded member
response: one verified temporary file for compressed members, or diskless
streaming for prepared whole objects. It never allocates native pixels on that
fallback. Corruption/provider failures do not select another representation.
Remaining workspace/worker/RAM pressure returns retryable 503, not an empty result
or unsupported-content error. Managed Comic OCR separately uses a disk-budgeted
lease of the exact original page, not the complete-bytes helper. Local Paddle
borrows the file through lazy prediction/normalization; Official API multipart
reads stay bounded and cancellation drains active work before releasing the file.
This closes original-input hydration, not native model/pixel or result-memory
limits. See [the OCR input contract](content-ocr-runtime.md#managed-locals3-inputs).
Native/client and live-provider qualification remain release gates.

Service and real HTTP tests cover both SQL engines and byte adapters, original
removal, exact page/cover output, projection parity, stale binding, warm-cache
withdrawal, single-connection separation, cancellation and one contiguous provider
stream for compressed spans above the small-range helper's bound. The App-owned
OCR service and batch scheduler also consume this directory and exact original
page path, with fresh admission after queue waits and final publication rechecks;
see [Content OCR](content-ocr-runtime.md#managed-locals3-inputs). Actual received
upload-to-bundle/page tests also cover CBZ, alternate-codec ZIP, image-page EPUB
and RAR4/stored RAR5. Cross-client runtime journeys, live providers and remaining
native compression-mode/platform qualification stay implementation-plan gates.

### Offline Retained Comic Relocation

The reviewed migration journal accepts a Comic original plus a private retained
page map, captured from the legacy reader's archive-entry locators in exact
page-index order. Do not regenerate this evidence by sorting entries with the
new parser. For example, the inventory entry is:

```json
{
  "kind": "comic",
  "item_id": 42,
  "original": "originals/book.cbz",
  "page_map": "reviewed/pages.json"
}
```

Its `page_map` file is:

```json
{
  "version": 1,
  "source_id": "comic:stable-book-id:0",
  "document_revision": "sha256:EXACT_64_LOWERCASE_HEX_DIGEST",
  "pages": ["cover.png", "10.png", "2.png"]
}
```

Use the [same offline dry-run/review/apply/resume/rollback procedure](content-protocol-epub.md#offline-retained-epub-relocation).
The selected account, all SQL controls, original bytes and page-map bytes are
fingerprint-bound. The native worker reuses existing archive/member qualification,
then binds its complete page set to the approved old order. Missing/extra/duplicate
entries, wrong revision/source, mismatched indexed page count or a changed cover
page fail closed; they cannot silently renumber learning or OCR targets. The
indexed reader title, Comic metadata, cover identity, unit/source IDs, inactive
history and timestamps remain unchanged. Legacy Comic rows may have a null
checksum: their existing `document_revision` is the required byte identity.

Only complete publication receipts can activate. ZIP-qualified originals stay
members of the one archive; alternate-codec/RAR pages are prepared one at a time.
The common publisher reserves each fallback page's measured working bytes through
native work, PUT and physical cleanup, including cancellation. Rebuild callers
must not reserve a second copy of that same page allowance. Public bundles do not
expose the private retained entry map. Completed cutovers resume exact receipts;
rollback restores only this run's physical references and new grant, retaining
originals and learning. Inactive items stay private/prepared. This is not a backup
rehearsal, proof of every historical archive shape, or live-provider acceptance.

## Progress

Endpoints:

```http
GET /api/content/progress?source_type=comic&source_id=comic:{item_id}:0&document_revision=sha256:{digest}
PUT /api/content/progress
POST /api/content/progress/sync
POST /api/content/activity
```

PUT request shape:

```json
{
  "source_type": "comic",
  "source_id": "comic:comic-item-id:0",
  "document_revision": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "anchor": {
    "kind": "page",
    "index": 12
  }
}
```

Response shape:

```json
{
  "source_type": "comic",
  "source_id": "comic:comic-item-id:0",
  "document_revision": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "anchor": {
    "kind": "page",
    "index": 12
  },
  "updated_at": "2026-05-05T00:00:00Z"
}
```

New local-first clients use `POST /api/content/progress/sync`, not unconditional
PUT. Its request adds the previously observed `progress_version` (opaque 64-character
hex token returned by GET/PUT/sync) and optional sticky `is_completed` to the PUT
shape above. Comparison and persistence share the exact-document write lock.
A competing position returns 409 `content.page.progress.conflict`; a replay whose
effect is already present is acknowledged without changing activity timestamps.
GET and sync responses are `Cache-Control: no-store`.

Rules:

- `anchor.index` is 0-based.
- `anchor.index` must be less than page count.
- `anchor.kind` must be `page` for comics.
- PUT requires the manifest's exact `document_revision` (422 if absent, 409 if
  replaced). GET returns the current revision and only its matching cursor;
  legacy unversioned or different-version progress is not restored. The first
  write for a new version resets old completion/counting fields; same-version
  completion remains monotonic.
- Home Continue applies the same exact indexed revision eligibility: progress,
  active item and active unit must agree inside `builtin:visual-reading:local`.
  Only a `comic_book` item's canonical `comic:{item_id}:0` unit is eligible.
  Historical unversioned/other-version
  rows are retained but never advertised as a resumable current page. Filter
  unavailable or completed candidates before selecting the three most recent
  eligible comics; do not let stale recent rows hide valid older resumes. This
  projection reads the index only and never rehashes archives or migrates cursors.
- Managed progress resolves live membership, exact active unit/publication and
  source receipt entirely in SQL. It never asks the scanned-library provider for
  a filename, manifest body or source hash. Missing managed maps fail safely;
  they cannot select legacy file fallback. Before writes, the initial read
  session closes, then the shared item lock is acquired and managed maps are
  re-admitted under that lock through progress commit.
- Legacy scanned-content hash/snapshot verification stays outside the DB
  transaction. Hot legacy progress reuses a verified immutable lease without
  rehashing the whole archive. Final writes lock the active indexed revision;
  PostgreSQL uses row locks, SQLite acquires its writer with a timestamp-neutral
  update before rereading. An unindexed replacement cannot publish progress.
- Web and Mobile readers submit best-effort active reading time through `/api/content/activity` with `source_type: "comic"`, the canonical Comic `source_id`, `mode: "reading"`, the client's local date, and a positive `active_seconds_delta`.
- Activity is supplemental learning-statistics data. It must not replace, advance, or otherwise become the authority for page resume or completion.
- Backend `ContentProgress` owns synchronized progress; durable account-scoped
  device bookmarks own local resume and unsynced navigation. These bookmarks are
  not disposable manifest/cache entries. Unavailable live progress is unknown,
  never permission for an unconditional server write or a default page-zero save.
  Local-first progress and conditional synchronization follow
  `docs/plans/2026-09-13-local-first-page-progress.md`. Cache clearing must retain
  bookmarks; exact document revision changes must not transplant them.

## Client Rules

- Mobile Home shows known Comic file formats from the source summary in the
  same cover-corner badge as Books, not beneath the title.
- Do not use archive entry names in clients.
- Do not build asset URLs outside central media URL helpers.
- Do not assume dimensions are present.
- Do not assume `item_id` equals filename.
- Do not infer page count from local files.
- Do not implement OCR outside the unified Content OCR capability and access-control path.
- Every new Comic format requires dependency and threat-model review.
- Do not add 7z archive, PDF, MOBI, or non-v1 OCR behavior under this protocol without dependency and threat-model review.
