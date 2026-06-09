# Content OCR Result Persistence Design

## Goal

Persist OCR page results so Visual Reading batch OCR remains available after navigation, refresh, backend restart, or service recreation. The storage model should be generic for future content OCR targets, while the current implementation continues to support only comic page OCR.

## Current State

- `content_ocr_jobs` persists batch job progress only.
- `ContentOcrResult` payloads are stored in `InMemoryContentOcrCacheStore`.
- `GET /api/content/ocr` reads the in-memory cache and returns `missing` when the process cache has no page result.
- `POST /api/content/ocr/scan` and batch job page scans reuse the in-memory cache inside one process, but results are lost on restart.
- `no_text` results are cached in memory, so blank pages can be rescanned after restart.

## Chosen Approach

Add a generic `content_ocr_results` table and make `ContentOcrService` read/write it before falling back to provider scans. The table shape supports future OCR targets, but service validation remains comic page only for this phase.

## Data Model

Add `ContentOcrResultRecord` with:

- `id`
- `user_id`
- `source_type`
- `source_id`
- `target_kind`
- `target_id`
- `target_index`
- `status`: `ready | no_text`
- `schema_version`
- `engine_signature`
- `normalization_signature`
- `result_json`: JSON payload from `ContentOcrResult.model_dump(mode="json")`
- `generated_at`
- `created_at`
- `updated_at`

Indexes:

- Lookup index on `user_id, source_id, target_kind, target_id`.
- Optional source scan index on `user_id, source_id`.

Uniqueness:

- `user_id, source_id, target_kind, target_id, schema_version, engine_signature, normalization_signature`.

This lets the same user and page keep one result per OCR engine/normalizer version. Future engine changes can create a new row without destructive migration.

## Data Flow

### Status

`GET /api/content/ocr` resolves and access-checks the target, then reads durable storage. If a durable result exists, it returns `ready` or `no_text` with the persisted `ContentOcrResult`. If not, it may check process memory as a secondary fast path, then returns `missing`.

### Manual Scan

`POST /api/content/ocr/scan` resolves the target and checks durable storage first. If found, it returns the existing result without calling the OCR provider. If missing, it scans the image, builds `ContentOcrResult`, writes durable storage, updates process cache, and returns the result.

### Batch Job

Batch jobs continue to process each page sequentially. For each page, `scan_page_for_job` checks durable storage first. Existing `ready` and `no_text` rows count as processed without calling the provider. Missing pages are scanned and persisted. Page failures do not write result rows and still increment `failed_targets`.

## Idempotency Contract

- `GET /api/content/ocr` is read-only and idempotent.
- `POST /api/content/ocr/scan` is effectively idempotent for the same user, source, target, schema, engine, and normalizer because existing durable results short-circuit provider calls.
- `POST /api/content/ocr/jobs` remains active-job idempotent: queued/processing jobs are reused. Completed jobs may create a new job, but page work is idempotent through durable OCR result lookup.
- `no_text` is persisted to avoid repeated scans of blank pages.

## Error Handling

- Provider failures are not persisted as OCR results.
- Job page-level provider failures increment `failed_targets` and retain `last_error`.
- JSON payload writes must use `model_dump(mode="json")` to preserve datetime serialization compatibility.
- Persisted payloads should be validated back through `ContentOcrResult.model_validate` before response use.

## Testing

- Model and migration tests cover `content_ocr_results` table naming and core unique/index fields.
- Service tests cover scan writes durable result, status reads durable result after service recreation, and `no_text` persistence.
- Service tests cover durable result reuse without duplicate provider reads.
- Job service tests cover existing durable results counting as processed without rescanning.
- Router tests cover manual scan followed by status read.

## Non-Goals

- No frontend API contract change.
- No force-rescan flag in this phase.
- No asset fingerprint invalidation in this phase.
- No OCR support beyond comic page targets in this phase.
