# Visual Reading OCR Jobs Design

## Context

Explore Collections currently renders most non-podcast sources as plain cover cards. Podcast library cards already have a top-right action button that opens a compact action area, including unsubscribe. Visual Reading cards need the same action affordance, with a first concrete action that starts OCR for every page in a comic and shows progress directly on the cover while processing.

Existing OCR support is page-scoped and synchronous:

- `GET /api/content/ocr` checks one comic page target.
- `POST /api/content/ocr/scan` scans one comic page target.
- `ContentOcrService.scan` only accepts `manual_current_target` today, although the schema already names `manual_item_batch` as a future trigger.
- OCR results are cached in the in-memory content OCR cache store.

Whole-comic OCR needs a persistent job/status layer so progress survives page navigation and browser refreshes.

## Recommended Approach

Add a dedicated backend OCR job model and API, then expose it through Visual Reading cover actions.

This keeps OCR job state separate from download records and avoids overloading unrelated source-subscription state. It also gives the UI a simple polling surface for cover progress.

## Backend Design

Add a `content_ocr_jobs` table scoped by user and source:

- `id`
- `user_id`
- `source_type`, initially `comic`
- `source_id`, normalized as `comic:{item_id}:0`
- `target_scope`, initially `item`
- `trigger`, initially `manual_item_batch`
- `status`: `queued | processing | completed | failed | cancelled`
- `total_targets`
- `processed_targets`
- `ready_targets`
- `no_text_targets`
- `failed_targets`
- `last_error`
- `started_at`, `completed_at`, `created_at`, `updated_at`

Indexes should support user/source status lookup. A uniqueness constraint for active jobs should prevent duplicate queued/processing jobs for the same `user_id + source_id + target_scope`. If PostgreSQL partial uniqueness is inconvenient for SQLite tests, enforce duplicate-start behavior in service code and keep a normal lookup index.

Add API endpoints under the existing content OCR router:

- `POST /api/content/ocr/jobs`
  - Body: `{ source_id: string, scope: "item", trigger: "manual_item_batch" }`
  - Returns the existing active job or creates and starts a new one.
- `GET /api/content/ocr/jobs?source_id=...&scope=item`
  - Returns the latest job for the source, or a `missing`/empty response shape.

The job worker should resolve the comic bundle/page count, then scan pages sequentially. For each page it should reuse the same provider path as current page OCR and write results through the existing OCR cache store. After each page it updates job counters and commits. Provider unavailable or repeated page failures should mark the job failed with `last_error`; individual page failures should increment `failed_targets` before deciding whether the whole job can continue.

Result persistence is intentionally not part of this design. Current page OCR results remain in the existing in-memory cache. If the backend restarts, the job progress record can remain, but page OCR results may need to be regenerated. Durable OCR result storage can be a later phase if users need offline or restart-stable OCR overlays.

## Frontend Design

Keep `CoverCard` generic. Extend `CollectionSourceGrid` with optional per-card slots:

- `renderCardActions?: (source) => ReactNode`
- `renderCardOverlay?: (source) => ReactNode`

The grid wraps each card in a relative container so callers can place a top-right menu and bottom progress overlay while preserving normal card click behavior. Action buttons must stop propagation so selecting a menu action does not open the comic.

`VisualReadingCollectionPanel` owns OCR job state for visible comics:

- Load latest OCR job status for each source when the panel loads.
- Start a job when the card menu action is clicked.
- Poll only while at least one visible job is `queued` or `processing`.
- Stop polling when all jobs are terminal or the panel unmounts.

Visual Reading card menu behavior:

- Closed state: top-right `MoreHorizontal` button.
- Open state: compact menu with `OCR all pages` or `Retry OCR`.
- Processing state: disable start/retry and show a spinner or progress text.
- Completed state: show `OCR ready` on the cover.
- Failed state: show `OCR failed` and allow retry.

Cover progress display:

- For queued/processing jobs, show a bottom progress bar and `OCR {percent}%` badge.
- Percent derives from `processed_targets / total_targets`, clamped to `0..100`.
- If `total_targets` is unknown, show indeterminate queued/processing text without a percentage.

Other collection card actions such as unsubscribe can reuse the same slot later. This first implementation should keep unsubscribe out of scope unless it is already available from the card data without additional source-to-subscription mapping work.

## Error Handling

Backend errors should preserve the existing content OCR failure model:

- Invalid source ID returns `400`.
- Missing or inaccessible comic returns `404`.
- OCR provider unavailable returns `503` from job creation if it fails before work starts, or job `failed` with `last_error` if it fails during work.

Frontend errors should stay local to the card:

- Starting failure leaves the menu open enough to show retry feedback.
- Polling failure should not block opening the comic.
- Failed jobs show a compact `OCR failed` cover badge and expose `Retry OCR`.

## Testing

Backend tests:

- Creating a Visual Reading OCR job initializes counts and starts processing.
- Starting the same source while a job is queued/processing returns the existing job.
- Worker updates `processed_targets`, terminal status, and failure counters.
- Invalid/non-comic source IDs are rejected.

Frontend tests:

- `CollectionSourceGrid` card action clicks do not call `onOpenSource`.
- Visual Reading card action starts an OCR job.
- Queued/processing/completed/failed OCR states render the expected cover badges.
- Polling stops after terminal statuses.

Manual verification:

- Use `CONTENT_OCR_PROVIDER=fake` with a small comic.
- Start OCR from the Visual Reading cover menu.
- Confirm cover progress advances and reaches `OCR ready`.
- Open the comic and confirm page OCR overlays can use cached results where available.
