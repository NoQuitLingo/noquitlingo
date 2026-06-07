# Content OCR V1 Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build the first gated Content OCR v1 slice: generic backend OCR contract with Comic current-page support, fake-provider test data, and Web fake-provider interaction, without real OCR worker, whole-item batch, EPUB, PDF, screenshot OCR, or Mobile implementation.

**Architecture:** The backend owns source/target validation, access checks, provider/cache orchestration, and app-owned `content-ocr-v1` models. Web consumes fake normalized OCR results through the same schema shape and renders a conservative image overlay with token chooser before dictionary lookup. Mobile remains deferred until backend/Web fake-provider gates pass.

**Tech Stack:** FastAPI, Pydantic, SQLAlchemy async, React/Vite, Testing Library/Vitest, generated OpenAPI TypeScript types.

---

## Task 1: Protocol Documentation Updates

**Files:**
- Modify: `docs/playbooks/comic-content-protocol.md`
- Modify: `docs/playbooks/content-protocol-epub.md`

**Steps:**
1. Add failing documentation guard or grep-style verification if an existing docs guard exists; otherwise update docs first and verify with targeted `rg` checks.
2. Update Comic protocol to state OCR is an optional unified Content capability, while preserving opaque `pages/{index}` assets and unchanged page progress.
3. Update EPUB/content protocol to reserve OCR capability metadata for image-backed/fixed-layout targets without implementing EPUB OCR in v1.
4. Verify the docs contain `metadata.capabilities.ocr`, `manual_current_target`, and explicit v1 exclusions.

## Task 2: Backend OCR Models And Strict Source Identity

**Files:**
- Modify: `app/models/content/content_schemas.py`
- Modify: `app/services/core/source_id.py`
- Test: `tests/test_source_id.py`
- Test: `tests/test_content_ocr_models.py`

**Steps:**
1. Write failing tests for strict OCR source id validation accepting `comic:<item_id>:0` and rejecting extra fields, missing unit index, unsupported source types for v1, and malformed indexes.
2. Write failing tests for minimal `content-ocr-v1` model serialization, status discrimination, bbox shape, region/line hierarchy, and untrusted geometry flags.
3. Add a strict helper without changing existing lax `parse_source_id()` behavior.
4. Add Pydantic models for `OcrTarget`, `ContentOcrStatusResponse`, `ContentOcrScanRequest`, `ContentOcrScanResponse`, `ContentOcrResult`, regions, lines, words, bbox, diagnostics, and trigger policy.
5. Run targeted backend tests and confirm green.

## Task 3: Backend Comic Resolver, Fake Provider, Cache Store, And Routes

**Files:**
- Create: `app/api/routers/content_interfaces/content_ocr.py`
- Modify: `app/api/routers/content_interfaces/content.py`
- Create: `app/services/content/ocr/content_ocr_service.py`
- Create: `app/services/content/ocr/providers.py`
- Create: `app/services/content/ocr/cache_store.py`
- Test: `tests/test_content_ocr_service.py`
- Test: `tests/test_content_ocr_router.py`

**Steps:**
1. Write failing tests for `GET /api/content/ocr` returning `missing` for an authorized Comic page with no cache and rejecting invalid target/source ids.
2. Write failing tests for `POST /api/content/ocr/scan` returning `ready` from the fake provider for a Comic `page` target and no learning/log side effects.
3. Write failing tests that unsupported EPUB/PDF/client-capture targets are rejected in v1.
4. Implement a thin route module and include it from the composed content router.
5. Implement Comic-only metadata resolution using existing Comic provider/index patterns and opaque `pages/{index}` semantics.
6. Implement an in-memory or process-local fake/dev cache store sufficient for tests, with deterministic cache key inputs and no batch/job semantics.
7. Implement a fake provider returning normalized `content-ocr-v1` data for test/dev use.
8. Run targeted backend tests and, if models changed OpenAPI, run `pnpm turbo gen:types`.

## Task 4: Web Coordinate Helpers And Fake OCR Overlay

**Files:**
- Modify: `apps/web/src/views/comic/comicReaderState.ts`
- Modify: `apps/web/src/views/comic/comicReaderState.test.ts`
- Modify: `apps/web/src/views/comic/ComicReaderView.tsx`
- Test: `apps/web/src/views/comic/ComicReaderView.behavior.test.tsx`

**Steps:**
1. Write failing unit tests for mapping original-image OCR bbox coordinates to rendered image rect coordinates and rejecting untrusted geometry.
2. Implement minimal coordinate helpers.
3. Write failing behavior tests for clicking fake OCR over a page-navigation zone opening a token chooser instead of turning pages.
4. Write failing behavior tests for token selection calling dictionary lookup with `{ sourceType: "comic", sourceId }` and no lookup before token selection.
5. Add fake normalized OCR data guarded as fake/dev data only.
6. Render an OCR overlay above page nav zones, token chooser above controls, and `WordInspector` above reader layers.
7. Add `O` toggle and `Escape` priority guards without breaking normal page shortcuts.
8. Run targeted web tests.

## Task 5: Gate Report And Mobile Deferral

**Files:**
- Create/update: `docs/evals/content-ocr/YYYY-MM-DD-web-interaction.md` only if a human/manual eval is performed.
- No Mobile product code in this batch.

**Steps:**
1. Run backend and Web targeted gates.
2. Summarize completed implementation, test outputs, and blocked gates.
3. State explicitly that Mobile, real PaddleOCR worker, model spike artifacts, and whole-item batch remain deferred until the relevant decision gates pass.
