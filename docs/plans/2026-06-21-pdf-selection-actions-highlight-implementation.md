# PDF Selection Actions And Persistent Highlight Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace automatic PDF selection lookup with an explicit action menu and add backend-persisted multi-color PDF highlights with deletion.

**Architecture:** Add a content annotation backend slice for authenticated PDF highlights, then wire the PDF.js textLayer selection payload into a frontend floating action menu. Saved highlights render through the existing non-interactive SVG overlay and stay separate from Sentence Study and review queues.

**Tech Stack:** FastAPI, SQLAlchemy async, Alembic, Pydantic, React, Vitest, PDF.js textLayer, Tailwind/design tokens.

---

### Task 1: Backend Annotation Contract

**Files:**
- Create: `app/models/content/content_annotation_schemas.py`
- Modify: `app/models/content/content_orm.py`
- Create: `app/services/content/core/content_annotation_service.py`
- Create: `app/api/routers/content_interfaces/content_annotations.py`
- Modify: `app/api/routers/content_interfaces/__init__.py`
- Create: `tests/test_content_annotations_router_unit.py`
- Create: `alembic/versions/<revision>_add_content_annotations.py`

**Steps:**
1. Write failing router/service tests for create, list, delete, validation, ownership, and PDF-only behavior.
2. Run `uv run pytest tests/test_content_annotations_router_unit.py -q` and confirm failures are missing module/route/model behavior.
3. Implement Pydantic schemas, SQLAlchemy ORM, service validation, router endpoints, and Alembic migration.
4. Re-run the focused backend tests and confirm they pass.

### Task 2: Frontend Annotation API Client

**Files:**
- Create: `apps/web/src/api/contentAnnotations.ts`
- Create: `apps/web/src/api/contentAnnotations.behavior.test.ts`

**Steps:**
1. Write failing API-client tests for list/create/delete URLs and payload shape.
2. Run focused Vitest file and confirm failures.
3. Implement minimal API wrapper functions and types.
4. Re-run focused API-client tests.

### Task 3: PDF.js Selection Payload And Overlay

**Files:**
- Modify: `apps/web/src/views/pdf/PdfJsPage.tsx`
- Modify: `apps/web/src/views/pdf/PdfJsPage.behavior.test.tsx`

**Steps:**
1. Update tests so text selection calls `onTextSelection` and does not call lookup directly.
2. Add tests for normalized rect payloads, menu anchor, saved highlight overlay colors, and clear-on-boundary behavior.
3. Run focused `PdfJsPage` tests and confirm failures.
4. Implement the new selection callback and saved highlight overlay rendering.
5. Re-run focused tests.

### Task 4: PDF Reader Action Menu

**Files:**
- Modify: `apps/web/src/views/pdf/PdfReaderView.tsx`
- Modify: `apps/web/src/views/pdf/PdfReaderView.behavior.test.tsx`

**Steps:**
1. Write failing tests that selecting text opens a menu without lookup, `Lookup` opens WordInspector, `Copy` copies text, `Highlight` creates and renders a saved highlight, and `Remove highlight` deletes it.
2. Add tests for menu dismissal on Escape/page/zoom and fallback mode hiding highlight creation.
3. Run focused reader tests and confirm failures.
4. Implement annotation loading, menu state, create/delete flows, optimistic UI, and dismissal behavior.
5. Re-run focused reader tests.

### Task 5: Verification

**Commands:**
- `uv run pytest tests/test_content_annotations_router_unit.py -q`
- `pnpm --filter @lumoralingo/web test:ui -- contentAnnotations.behavior.test.ts PdfJsPage.behavior.test.tsx PdfReaderView.behavior.test.tsx pdfTextLayer.behavior.test.ts pdfDocumentLoader.behavior.test.ts`
- `pnpm --filter @lumoralingo/web typecheck`
- `git diff --check`

**Manual Chrome checks:**
- Select PDF text and confirm no lookup opens until clicking `Lookup`.
- Create multiple highlight colors, refresh, and confirm persistence.
- Remove a highlight, refresh, and confirm deletion.
- Zoom and confirm saved highlights remain aligned.

**Commit:**
- Skip unless the user explicitly requests a commit.
