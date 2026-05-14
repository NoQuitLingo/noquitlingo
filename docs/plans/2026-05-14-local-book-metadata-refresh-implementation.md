# Local Book Metadata Refresh Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Automatically and idempotently enrich Local Reading Source books with covers and metadata during shelf refresh when `ebook-convert` is available.

**Architecture:** Add a backend enrichment service used only by `builtin:reading:local` refresh. The service keeps conversion outputs deterministic under `CONTENT_ROOT/cache/converted-epub/{record.id}.epub`, reuses existing cache files, and writes explicit metadata status fields into `SourceItem.detail_json` through the existing refresh flow.

**Tech Stack:** FastAPI backend, SQLAlchemy async sessions, Python pathlib/subprocess via existing `book_conversion_service`, pytest, existing local book scanner and content asset route.

---

### Task 1: Add Local Metadata Enrichment Service

**Files:**
- Create: `app/services/content/local_book_metadata_service.py`
- Test: `tests/test_local_book_metadata_service_unit.py`

**Step 1: Write the failing tests**

Create tests for these behaviors:

- EPUB with embedded cover returns `metadata_status="ready"`, no conversion, and `cover_url` available.
- MOBI/AZW3 with existing cached EPUB skips conversion and returns `epub_filename="local-cache/{record.id}.epub"`.
- MOBI/AZW3 without cache and missing converter returns `metadata_status="needs_tool"` and does not raise.
- MOBI/AZW3 successful conversion writes deterministic cache filename and returns `metadata_status="ready"`.

Use fake `LocalBookRecord` objects and a fake runner for conversion. Use `tests/helpers/epub_fixtures.py` for EPUBs with cover resources.

**Step 2: Run tests to verify RED**

Run:

```powershell
uv run pytest tests/test_local_book_metadata_service_unit.py -q
```

Expected: FAIL because `local_book_metadata_service.py` does not exist.

**Step 3: Implement the minimal service**

Create a small dataclass result:

```python
@dataclass(frozen=True)
class LocalBookMetadataResult:
    cover_url: str | None
    epub_filename: str | None
    metadata_status: str
    metadata_message: str | None
```

Implement:

```python
def enrich_local_book_metadata(
    record: LocalBookRecord,
    *,
    local_epub_dir: Path,
    converted_epub_dir: Path,
    converter_binary: str,
    timeout_seconds: int,
    runner: Callable[[list[str], int], str] | None = None,
) -> LocalBookMetadataResult:
```

Rules:

- If `build_local_book_cover_url(record)` already returns a URL, return ready.
- If `record.primary_format == "pdf"`, return unsupported unless an external cover exists.
- If convertible and cached EPUB exists, return `epub_filename` and cover URL if available.
- If convertible and no cached EPUB, call `ensure_local_book_epub(...)`.
- Catch `BookConversionError` and map missing converter messages to `needs_tool`; other failures to `failed`.

**Step 4: Run tests to verify GREEN**

Run:

```powershell
uv run pytest tests/test_local_book_metadata_service_unit.py -q
```

Expected: PASS.

### Task 2: Wire Enrichment Into Local Reading Refresh

**Files:**
- Modify: `app/services/content/source_subscription_refresh.py`
- Test: `tests/test_source_shelf_router_unit.py`

**Step 1: Write the failing shelf refresh tests**

Add/extend tests proving:

- `GET /api/subscriptions/{local_id}/shelf?include_cover=true` returns a local MOBI cover after enrichment when conversion succeeds.
- Repeating the shelf call does not invoke conversion twice when the cache exists.
- Missing converter returns shelf item with `detail_json` status fields persisted indirectly by querying `SourceItem.detail_json` after refresh.

**Step 2: Run targeted tests to verify RED**

Run:

```powershell
uv run pytest tests/test_source_shelf_router_unit.py -q
```

Expected: new tests fail because refresh does not call enrichment yet.

**Step 3: Update `_local_book_entry`**

In `source_subscription_refresh.py`, call `enrich_local_book_metadata(record, ...)` before building the entry.

Populate:

- `cover_url` from result.
- `detail_json["epub_filename"]` when present.
- `detail_json["metadata_status"]`.
- `detail_json["metadata_message"]`.

Keep existing mode capability behavior. Do not make PDF readable.

**Step 4: Run targeted tests to verify GREEN**

Run:

```powershell
uv run pytest tests/test_source_shelf_router_unit.py -q
```

Expected: PASS.

### Task 3: Preserve Open-Time Conversion Fallback

**Files:**
- Modify: `app/services/content/source_subscription_service.py` only if needed
- Test: `tests/test_source_shelf_router_unit.py`

**Step 1: Add regression coverage if not already present**

Ensure existing `test_open_mobi_local_book_materializes_epub_before_reading` still passes when `detail_json.epub_filename` may already exist from refresh.

Add a small assertion that open uses existing `epub_filename` without calling conversion when present.

**Step 2: Run test to verify behavior**

Run:

```powershell
uv run pytest tests/test_source_shelf_router_unit.py::test_open_mobi_local_book_materializes_epub_before_reading -q
```

Expected: PASS or fail only if open path needs a minimal guard.

**Step 3: Implement minimal fix if needed**

If failing, update `materialize_local_book_epub` to return existing `detail_json.epub_filename` before reconstructing the record. This behavior already exists and should remain unchanged.

### Task 4: Frontend Status Visibility

**Files:**
- Modify: `packages/api/src/schema.d.ts` only if generated types are required after backend schema changes
- Modify: `apps/web/src/views/sourceSubscriptions/ShelfItemsGrid.tsx`
- Test: existing web tests only unless a small pure helper is extracted

**Step 1: Keep UI minimal**

Do not add a full job/progress UI in this phase. Use existing summary/status surfaces if available.

Show a subtle text/status for local books when metadata status is not `ready`, for example:

- `needs_tool`: `Install Calibre / ebook-convert to extract cover`
- `unsupported`: `Cover extraction not supported for PDF yet`
- `failed`: `Metadata extraction failed`

If current API models do not expose `detail_json`, skip UI status and keep backend status stored for follow-up. Do not widen public API unless necessary.

**Step 2: Run web targeted tests/typecheck**

Run:

```powershell
pnpm --filter @lumoralingo/web typecheck
```

Expected: PASS.

### Task 5: Verification

**Files:**
- No new files unless tests reveal gaps.

**Step 1: Run backend focused tests**

Run:

```powershell
uv run pytest tests/test_local_book_metadata_service_unit.py tests/test_local_book_cover_service_unit.py tests/test_source_shelf_router_unit.py tests/test_content_bundle_router_unit.py -q
```

Expected: PASS.

**Step 2: Run web focused tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test src/views/navDashboard/shelfCoverHydration.test.ts src/views/navDashboard/sourceCards.test.ts
pnpm --filter @lumoralingo/web typecheck
```

Expected: PASS.

**Step 3: Manual live verification**

After ensuring the backend process can see the updated `PATH` with `ebook-convert`, refresh Local Reading Source and query:

```powershell
GET /api/subscriptions/{local_subscription_id}/shelf?include_cover=true
```

Expected:

- Convertible MOBI/AZW3 entries with successful conversion have stable `cover_url` values when converted EPUB contains a cover.
- Repeating refresh does not create duplicate cache files or rerun conversion for already cached records.
- PDF entries remain visible and explain unsupported metadata/cover extraction.

**Step 4: Commit only if explicitly requested**

Do not commit automatically. If the user asks to commit, use the repository commit protocol.
