# Readable Local Cache EPUB Filenames Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Rename local converted/cached EPUB files from opaque `local-book-*.epub` names to readable title-based filenames while preserving stable access and updating existing DB references.

**Architecture:** Add one shared local-cache naming helper and use it everywhere that creates or reads converted local EPUB cache files. Keep legacy `{record.id}.epub` lookup as a migration source, move old cache/log files to the new deterministic filename, and update `SourceItem.detail_json.epub_filename` for local book records.

**Tech Stack:** FastAPI backend, SQLAlchemy async sessions, Python pathlib/shutil, pytest, existing local book scanner and content resource paths.

---

### Task 1: Add Readable Cache Filename Helpers

**Files:**
- Create: `app/services/content/local_book_cache_names.py`
- Test: `tests/test_local_book_cache_names_unit.py`

**Steps:**
1. Write failing tests for slug generation, short ID suffix, ASCII-only output, and legacy filename detection.
2. Run `uv run pytest tests/test_local_book_cache_names_unit.py -q` and confirm RED.
3. Implement helpers for `build_local_book_cache_basename`, `build_local_book_cache_filename`, `build_local_book_cache_path`, and `legacy_local_book_cache_path`.
4. Rerun tests and confirm GREEN.

### Task 2: Use Readable Names In Conversion, Metadata, And Covers

**Files:**
- Modify: `app/services/content/book_conversion_service.py`
- Modify: `app/services/content/local_book_metadata_service.py`
- Modify: `app/services/content/local_book_cover_service.py`
- Tests: `tests/test_book_conversion_service_unit.py`, `tests/test_local_book_metadata_service_unit.py`, `tests/test_local_book_cover_service_unit.py`

**Steps:**
1. Add failing tests that conversion returns `local-cache/{slug}-{shortid}.epub`, existing legacy cache is migrated, and cover lookup can read new cache names.
2. Implement minimal helper usage and legacy migration.
3. Rerun focused tests and confirm GREEN.

### Task 3: Migrate Existing DB References

**Files:**
- Create: `app/services/content/local_book_cache_migration.py`
- Create or update test: `tests/test_local_book_cache_migration_unit.py`
- Optional script: `scripts/migrate_local_book_cache_names.py`

**Steps:**
1. Write failing async tests for renaming old cache/log files and updating `SourceItem.detail_json.epub_filename`.
2. Implement idempotent migration over scanned local book records and active local source items.
3. Add a small script to run the migration for the configured `CONTENT_ROOT`.
4. Run migration against the current local DB/content root once.

### Task 4: Verify

**Commands:**
- `uv run pytest tests/test_local_book_cache_names_unit.py tests/test_book_conversion_service_unit.py tests/test_local_book_metadata_service_unit.py tests/test_local_book_cover_service_unit.py tests/test_source_shelf_router_unit.py tests/test_source_subscription_service_download_dedupe_unit.py tests/test_content_bundle_router_unit.py -q`
- `pnpm --filter @lumoralingo/web test src/views/navDashboard/shelfCoverHydration.test.ts src/views/navDashboard/sourceCards.test.ts`
- `pnpm --filter @lumoralingo/web typecheck`
- `git diff --check`

Expected: all pass; current `CONTENT_ROOT/cache/converted-epub` contains readable filenames and local DB `epub_filename` points at those new names.
