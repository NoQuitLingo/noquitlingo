# Comic Backend Acceptance Verification Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Verify the ZIP/CBZ comic backend is complete enough to support Web and Mobile reader work without changing backend behavior during client implementation.

**Architecture:** Treat backend acceptance as a gate between provider hardening and client work. The gate combines focused automated tests, EPUB/content regressions, API-level manual checks against real local samples, and a short evidence record that future client work can rely on.

**Tech Stack:** FastAPI, pytest, PowerShell, `pnpm turbo gen:types`, existing content catalog/bundle/asset/progress APIs, local comic samples under `C:\content\nce-content-download-local\comics`.

---

## Scope

Accept:

- ZIP/CBZ archives listed through `GET /api/content/catalog/comic`.
- Single-unit comic content exposed through `GET /api/content/units/comic/{item_id}` and `/with-status`.
- Image-page bundles exposed through `GET /api/content/bundle?source_id=comic:{item_id}:0`.
- Page bytes exposed through `GET /api/content/asset?source_id=comic:{item_id}:0&path=pages/{index}`.
- Page progress persisted through `GET` and `PUT /api/content/progress` with `source_type=comic` and `anchor.kind=page`.
- ComicInfo metadata, manifest cache, cover selection, page dimensions, and invalid-archive behavior from the hardening phase.

Do not accept:

- Any Web or Mobile rendering behavior.
- `/nav`, source shelf, or subscription UI integration.
- RAR/7z/PDF/MOBI/OCR support.
- Real sample files committed to git.

## Acceptance Criteria

Backend is accepted only when all criteria pass:

- Focused comic backend tests pass.
- Content catalog, bundle, and progress router regression tests pass.
- EPUB/content regression tests pass.
- Type generation succeeds and generated diffs are expected.
- Local sample API checks show at least one ZIP and one CBZ item can be listed, bundled, and served as page bytes.
- `少女終末旅行卷_01.epub` remains outside ComicProvider and continues to be handled by EPUB/image-heavy logic.
- Invalid or unsupported archives fail safely with `400` or are skipped during catalog scanning, depending on the existing provider rule.

## Task 1: Record Verification Baseline

**Files:**

- Read: `docs/plans/2026-05-05-comic-backend-hardening-implementation.md`
- Read: `app/services/content_providers/comic/`
- Output: local terminal evidence only unless user asks for a permanent report

**Step 1: Check worktree status**

Run:

```powershell
git status --short
```

Expected: only intentional documentation or comic backend changes are present. Do not revert unrelated user changes.

**Step 2: Record commit baseline**

Run:

```powershell
git log -10 --oneline
```

Expected: recent comic backend commits are visible and can be referenced in the final acceptance note.

**Step 3: Confirm hardening files exist**

Run:

```powershell
$required = @(
  "app/services/content_providers/comic/types.py",
  "app/services/content_providers/comic/comic_info.py",
  "app/services/content_providers/comic/manifest.py",
  "app/services/content_providers/comic/manifest_cache.py",
  "app/services/content_providers/comic/manifest_builder.py",
  "app/services/content_providers/comic/provider.py"
)
$missing = $required | Where-Object { -not (Test-Path -LiteralPath $_) }
if ($missing) { $missing; throw "Missing hardening files" } else { "COMIC_HARDENING_FILES_OK" }
```

Expected: `COMIC_HARDENING_FILES_OK`.

## Task 2: Run Focused Comic Backend Tests

**Files:**

- Test: `tests/test_comic_schemas_unit.py`
- Test: `tests/test_comic_fixtures_unit.py`
- Test: `tests/test_comic_archive_reader_unit.py`
- Test: `tests/test_comic_manifest_types_unit.py`
- Test: `tests/test_comic_info_unit.py`
- Test: `tests/test_comic_manifest_unit.py`
- Test: `tests/test_comic_manifest_cache_unit.py`
- Test: `tests/test_comic_image_metadata_unit.py`
- Test: `tests/test_comic_library_repository_unit.py`
- Test: `tests/test_comic_manifest_builder_unit.py`
- Test: `tests/test_comic_provider_unit.py`

**Step 1: Run the focused test set**

Run:

```powershell
uv run pytest tests/test_comic_schemas_unit.py tests/test_comic_fixtures_unit.py tests/test_comic_archive_reader_unit.py tests/test_comic_manifest_types_unit.py tests/test_comic_info_unit.py tests/test_comic_manifest_unit.py tests/test_comic_manifest_cache_unit.py tests/test_comic_image_metadata_unit.py tests/test_comic_library_repository_unit.py tests/test_comic_manifest_builder_unit.py tests/test_comic_provider_unit.py -v
```

Expected: all tests pass. If `tests/test_comic_image_metadata_unit.py` does not exist after hardening, acceptance fails because page-dimension behavior lacks a focused test.

**Step 2: Investigate any failure before continuing**

If a test fails, use `systematic-debugging` before changing code. Do not continue to client protocol freeze until this suite is green.

## Task 3: Run Content Router And Progress Regressions

**Files:**

- Test: `tests/test_content_catalog_router_unit.py`
- Test: `tests/test_content_bundle_router_unit.py`
- Test: `tests/test_content_progress_service_unit.py`
- Test: `tests/test_content_progress_router_unit.py`

**Step 1: Run router/progress tests**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_content_progress_service_unit.py tests/test_content_progress_router_unit.py -v
```

Expected: all tests pass, including comic catalog, bundle, asset, page-total validation, and page-progress validation cases.

## Task 4: Run EPUB And Shared Content Regressions

**Files:**

- Test: `tests/test_epub_asset_service.py`
- Test: `tests/test_epub_blocks.py`
- Test: `tests/test_epub_listing.py`
- Test: `tests/test_content_catalog_router_unit.py`
- Test: `tests/test_content_bundle_router_unit.py`
- Test: `tests/test_content_progress_service_unit.py`

**Step 1: Run EPUB/content regression tests**

Run:

```powershell
uv run pytest tests/test_epub_asset_service.py tests/test_epub_blocks.py tests/test_epub_listing.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_content_progress_service_unit.py -v
```

Expected: all tests pass. Existing EPUB catalog, asset, bundle, and progress behavior must not regress while adding comic support.

## Task 5: Generate And Inspect API Types

**Files:**

- Modify if generated: `packages/api/src/schema.d.ts`
- Modify if generated: `apps/web/src/types/schema.d.ts`
- Modify if generated: `apps/web/openapi.json`

**Step 1: Run OpenAPI type generation**

Run:

```powershell
pnpm turbo gen:types
```

Expected: command succeeds.

**Step 2: Inspect generated diffs**

Run:

```powershell
git diff -- packages/api/src/schema.d.ts apps/web/src/types/schema.d.ts apps/web/openapi.json
```

Expected: diffs are limited to expected comic/progress schema changes. No unrelated API contract churn.

## Task 6: Run Real-Sample API Verification

**Files:**

- Real samples only: `C:\content\nce-content-download-local\comics`
- Do not modify or commit sample archives

**Step 1: Start backend with local comic sample directory**

Run in a terminal:

```powershell
$env:LOCAL_COMIC_LIBRARY_DIR = "C:\content\nce-content-download-local\comics"
pnpm turbo dev --filter=@lumoralingo/backend
```

Expected: backend starts without catalog scan crashes.

**Step 2: Authenticate in a second terminal**

Run:

```powershell
$base = "http://127.0.0.1:8000"
$login = Invoke-RestMethod -Method Post "$base/api/auth/login" -ContentType "application/json" -Body (@{ email = "admin@test.com"; password = "111admin@test.com" } | ConvertTo-Json)
$headers = @{ Authorization = "Bearer $($login.access_token)" }
"AUTH_OK"
```

Expected: `AUTH_OK`.

**Step 3: Verify catalog**

Run:

```powershell
$catalog = Invoke-RestMethod -Headers $headers "$base/api/content/catalog/comic"
$catalog.source_type
$catalog.items | Select-Object -First 5 id, filename, title, page_count, thumbnail_url, cover_asset_path
```

Expected:

- `source_type` is `comic`.
- `15分钟 00-36 END.cbz` appears as a comic item.
- `bobby_make_believe.zip` appears as a comic item.
- The `.epub` sample does not appear in comic catalog.
- Each listed comic item has `id`, `filename`, `title`, and positive `page_count`.

**Step 4: Verify units**

Run after choosing one catalog item:

```powershell
$item = $catalog.items | Where-Object { $_.filename -like "*.cbz" -or $_.filename -like "*.zip" } | Select-Object -First 1
$units = Invoke-RestMethod -Headers $headers "$base/api/content/units/comic/$($item.id)"
$units.units[0]
```

Expected:

- `source_id` is `comic:{item_id}:0`.
- `progress_unit` is `page`.
- `content_profile` is `image_pages`.
- `progress_total` equals catalog `page_count`.

**Step 5: Verify bundle**

Run:

```powershell
$sourceId = $units.units[0].source_id
$bundle = Invoke-RestMethod -Headers $headers "$base/api/content/bundle?source_id=$([uri]::EscapeDataString($sourceId))"
$bundle.source_type
$bundle.metadata.page_count
$bundle.metadata.page_refs[0]
$bundle.blocks[0]
```

Expected:

- `source_type` is `comic`.
- `metadata.progress_unit` is `page`.
- `metadata.content_profile` is `image_pages`.
- `metadata.page_refs` length equals `metadata.page_count`.
- `blocks` are `image` blocks with `page_index` and `image_path` like `pages/0`.

**Step 6: Verify asset bytes**

Run:

```powershell
$assetPath = $bundle.metadata.page_refs[0].asset_path
$assetUrl = "$base/api/content/asset?source_id=$([uri]::EscapeDataString($sourceId))&path=$([uri]::EscapeDataString($assetPath))"
$asset = Invoke-WebRequest -Headers $headers $assetUrl
$asset.StatusCode
$asset.Headers["Content-Type"]
$asset.RawContentLength
```

Expected:

- Status is `200`.
- Content-Type is an image MIME type.
- Raw content length is greater than zero.

**Step 7: Verify page progress**

Run:

```powershell
$body = @{ source_type = "comic"; source_id = $sourceId; anchor = @{ kind = "page"; index = 1 } } | ConvertTo-Json -Depth 4
$saved = Invoke-RestMethod -Method Put -Headers $headers "$base/api/content/progress" -ContentType "application/json" -Body $body
$loaded = Invoke-RestMethod -Headers $headers "$base/api/content/progress?source_type=comic&source_id=$([uri]::EscapeDataString($sourceId))"
$saved.anchor
$loaded.anchor
```

Expected: both saved and loaded anchors are `{ kind: "page", index: 1 }`.

## Task 7: Verify Invalid Archive Behavior

**Files:**

- Temporary manual archive only, outside git-tracked paths

**Step 1: Add a temporary invalid ZIP under the sample directory**

Run:

```powershell
Set-Content -LiteralPath "C:\workspace\lumoralingo\content\comics\_tmp_invalid.cbz" -Value "not a real zip"
```

Expected: file is created only for local verification.

**Step 2: Re-query catalog or asset behavior**

Run:

```powershell
Invoke-RestMethod -Headers $headers "$base/api/content/catalog/comic"
```

Expected: backend does not crash. Depending on the implemented rule, invalid archive is skipped or an item-specific request returns a controlled `400`/`404`.

**Step 3: Remove temporary invalid archive**

Run:

```powershell
Remove-Item -LiteralPath "C:\workspace\lumoralingo\content\comics\_tmp_invalid.cbz"
```

Expected: temporary verification file is removed.

## Task 8: Write Acceptance Evidence

**Files:**

- Optional create: `docs/verification/comic-backend-acceptance-YYYY-MM-DD.md`
- Or include evidence in the final response if no permanent report is requested

**Step 1: Summarize automated verification**

Record:

```text
Focused comic tests: PASS, <count> passed
Router/progress tests: PASS, <count> passed
EPUB/content regressions: PASS, <count> passed
Type generation: PASS
```

**Step 2: Summarize manual verification**

Record:

```text
CBZ sample listed: PASS
ZIP sample listed: PASS
EPUB excluded from comic catalog: PASS
Bundle page_refs match page_count: PASS
Asset bytes served with image content type: PASS
Page progress saved and loaded: PASS
Invalid archive handled safely: PASS
```

**Step 3: State acceptance result**

Expected final result:

```text
Comic backend accepted for Web reader implementation.
```

Do not claim acceptance if any test or manual check was skipped without an explicit reason.
