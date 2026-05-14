# Local Book Metadata Refresh Design

## Goal

When the user opens or refreshes Local Reading Source, LumoraLingo should automatically and idempotently enrich local books with covers and basic metadata whenever safe tooling is available. Users should see clear status for books that are still processing, unsupported, missing Calibre tooling, or failed.

## Scope

- Applies to `builtin:reading:local` only.
- Covers local EPUB, MOBI, AZW, and AZW3 metadata/cover enrichment.
- Keeps PDF listed but does not make PDF reading a supported mode in this phase.
- Does not mutate user source files. Generated artifacts stay under `CONTENT_ROOT/cache/converted-epub` and future metadata sidecars/cache paths.

## User Experience

- Local books appear immediately when the shelf is loaded.
- On refresh, the backend attempts metadata enrichment for local books before returning the shelf.
- If `ebook-convert` is available, convertible books may be converted into the managed EPUB cache so cover and metadata can be read from the converted EPUB.
- If conversion is unavailable or fails, the shelf still renders fallback cards and exposes a status/reason so the UI can explain what happened.
- Re-refreshing is safe: completed conversions are reused, successful cover URLs stay stable, and failed states can be retried without creating duplicate artifacts.

## Architecture

Extend the local book refresh path in `app/services/content/source_subscription_refresh.py` with an enrichment step that runs only for local Reading source records. This step uses a small service to decide whether a record already has a usable cover, whether a cached converted EPUB exists, or whether a conversion should be attempted.

The enrichment service should treat conversion as an idempotent materialization operation. The output path remains deterministic: `CONTENT_ROOT/cache/converted-epub/{record.id}.epub`. If the file already exists and is non-empty, do not run `ebook-convert` again. If the source file is newer than the cached EPUB in a later phase, refresh policy can be added explicitly; this phase should avoid surprising repeated conversions.

## Data Flow

1. `scan_local_book_library(content_paths.local_books)` discovers `LocalBookRecord` items.
2. For each record, refresh calls metadata enrichment.
3. EPUB records are checked directly for embedded cover metadata.
4. MOBI/AZW/AZW3 records check for an external `cover.*`, then for an existing converted EPUB cache, then run conversion only if `ebook-convert` is available.
5. Refresh writes `SourceItem.cover_url`, `detail_json.epub_filename` when materialized, and metadata status fields into `detail_json`.
6. `/nav` and `/sources` use the existing shelf APIs. Local cover URLs are backend asset URLs under `/api/content/asset?source_id=local-book:...&path=cover`.

## Idempotency Rules

- Use stable record IDs and deterministic output paths.
- Never create duplicate conversion outputs for the same record.
- Do not re-convert when a non-empty cached EPUB already exists.
- Keep source files read-only.
- Refresh can be called repeatedly and should converge to the same `SourceItem` payload.
- Failed conversion writes a status/reason but does not delete source files or successful existing cache files.

## Status Contract

Add detail fields under `SourceItem.detail_json` for local books:

- `metadata_status`: `ready`, `needs_tool`, `processing`, `unsupported`, or `failed`.
- `metadata_message`: short user-readable reason.
- `epub_filename`: present when a source has been materialized into `local-cache/{record.id}.epub`.

The UI can initially use these fields as tooltip/subtitle text later; backend should populate them first.

## Error Handling

- Missing `ebook-convert`: mark convertible books as `needs_tool` and keep fallback cover if no external cover exists.
- Conversion failure: mark `failed` and store the conversion error message.
- PDF: mark `unsupported` for metadata/cover extraction in this phase unless an external `cover.*` exists.
- Cover asset read failure: keep `cover_url=None` and avoid breaking shelf responses.

## Testing

- Unit tests for enrichment idempotency: existing cache skips converter runner.
- Unit tests for convertible books: missing converter sets `needs_tool`; successful conversion writes `epub_filename` and enables cover URL when converted EPUB has a cover.
- Shelf refresh tests: local Reading shelf includes enriched status and cover URLs after refresh.
- Existing content asset tests continue to prove `/api/content/asset` serves local-book cover URLs.

## Out Of Scope

- Native MOBI/AZW3 parsing without Calibre.
- Full PDF reading or PDF cover extraction.
- Background job queue UI with progress updates.
- Modifying Calibre libraries or writing files next to user originals.
