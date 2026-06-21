# PDF Text Layer Selection Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace custom PDF bbox click lookup with PDF.js text-layer selection so users can drag-select words, phrases, and sentences like a normal PDF reader.

**Architecture:** Keep the existing backend PDF document asset, page progress, OCR fallback, and canvas rendering. Rework the web PDF page surface into canvas + PDF.js text layer + non-interactive SVG overlayer. Lookup and phrase actions come from browser DOM `Selection`, while saved/study highlights render from DOM `Range.getClientRects()`.

**Tech Stack:** React, Vite, Vitest/Testing Library, `pdfjs-dist`, browser Selection/Range APIs, SVG overlayer, existing `useWordExplainer` and PDF progress APIs.

**Repo Constraint:** Do not commit during execution unless the user explicitly asks. Each task ends with tests and `git diff --check` instead of a commit.

---

## Task 1: Add A PDF Text Layer Adapter

**Files:**
- Create: `apps/web/src/views/pdf/pdfTextLayer.ts`
- Create: `apps/web/src/views/pdf/pdfTextLayer.behavior.test.ts`
- Modify later only if needed: `apps/web/src/views/pdf/PdfJsPage.tsx`

**Step 1: Write failing tests**

Test the adapter as a small boundary around PDF.js so `PdfJsPage` does not depend directly on a fragile PDF.js export shape.

Expected cases:

- It clears the text layer container before rendering.
- It calls the available PDF.js text-layer renderer with `textContentSource`, `container`, and `viewport`.
- It awaits renderer completion.

Use a module mock for `pdfjs-dist` that exposes either `TextLayer` or `renderTextLayer`, matching the installed version during implementation.

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- pdfTextLayer.behavior.test.ts
```

Expected: FAIL because `pdfTextLayer.ts` does not exist.

**Step 2: Implement minimal adapter**

Create an adapter with this shape:

```ts
export type PdfTextLayerViewport = {
  width: number;
  height: number;
  clone?: (options?: { dontFlip?: boolean }) => PdfTextLayerViewport;
};

export type PdfTextLayerRenderTask = {
  promise?: Promise<unknown>;
  cancel?: () => void;
};

export async function renderPdfTextLayer(options: {
  container: HTMLElement;
  textContentSource: unknown;
  viewport: PdfTextLayerViewport;
}): Promise<PdfTextLayerRenderTask | null> {
  // Resolve the installed pdfjs-dist text-layer API here.
}
```

Implementation notes:

- Import from `pdfjs-dist` in the adapter, not in `PdfJsPage`.
- Prefer the installed API if it exposes `TextLayer`; otherwise support `renderTextLayer`.
- Clear `container.replaceChildren()` before render.
- Add `container.classList.add("textLayer")`.
- Return the render task so callers can cancel on page/zoom changes.

**Step 3: Verify**

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- pdfTextLayer.behavior.test.ts
```

Expected: PASS.

---

## Task 2: Replace BBox Lookup Tests With Selection Tests

**Files:**
- Modify: `apps/web/src/views/pdf/PdfJsPage.behavior.test.tsx`
- Modify: `apps/web/src/views/pdf/PdfJsPage.tsx`

**Step 1: Rewrite `PdfJsPage` tests to define the new behavior**

Replace bbox-click assertions with DOM selection assertions:

- The page renders a canvas and a `.textLayer` element.
- Text layer text is selectable DOM text.
- Drag/selecting `byte pair encoding` calls `onTextLookup("byte pair encoding", context)` on mouseup or selection finalization.
- Selecting `pair` calls `onTextLookup("pair", context)`.
- Clicking without a non-empty selection does not call lookup.
- SVG overlayer remains `aria-hidden`, `pointer-events: none`, and contains no text nodes.

Use a mocked `renderPdfTextLayer` that inserts spans into the supplied text layer container:

```tsx
vi.mock("./pdfTextLayer", () => ({
  renderPdfTextLayer: vi.fn(async ({ container }) => {
    container.replaceChildren();
    const span = document.createElement("span");
    span.textContent = "byte pair encoding";
    container.append(span);
    return { cancel: vi.fn(), promise: Promise.resolve() };
  }),
}));
```

Set a real browser selection in the test:

```tsx
const span = screen.getByText("byte pair encoding");
const range = document.createRange();
range.setStart(span.firstChild!, 5);
range.setEnd(span.firstChild!, 9);
const selection = window.getSelection();
selection?.removeAllRanges();
selection?.addRange(range);
fireEvent.mouseUp(span);
expect(onTextLookup).toHaveBeenCalledWith("pair", expect.stringContaining("byte pair encoding"));
```

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- PdfJsPage.behavior.test.tsx
```

Expected: FAIL because `PdfJsPage` still uses custom bbox click targets.

**Step 2: Implement selection-first `PdfJsPage`**

Change `PdfJsPage.tsx`:

- Remove custom `TextLayerItem` bbox construction as the lookup source of truth.
- Add refs for `pageRef`, `textLayerRef`, and `overlayRef`.
- After canvas render and `page.getTextContent()`, call `renderPdfTextLayer({ container, textContentSource, viewport })`.
- Add `onMouseUp` to the page surface. On mouseup:
  - Read `window.getSelection()`.
  - Ignore empty selections.
  - Ignore selections whose range containers are not inside `textLayerRef.current`.
  - Normalize whitespace.
  - Call `onTextLookup(selectedText, pageContext)`.
- Do not clear the browser selection immediately.

Keep `studyWords` rendering, but draw overlays from text-layer DOM ranges instead of synthetic bboxes. For the first pass, implement word matching inside each text node:

```ts
type OverlayRect = { id: string; text: string; left: number; top: number; width: number; height: number };
```

For each text node under `.textLayer`, find word matches, create a `Range`, call `range.getClientRects()`, subtract the page surface rect, and render SVG rects. If jsdom returns empty rects, tests can assert structure through mocked `getClientRects()`.

**Step 3: Verify**

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- PdfJsPage.behavior.test.tsx
```

Expected: PASS.

---

## Task 3: Preserve Reader-Level Behavior

**Files:**
- Modify: `apps/web/src/views/pdf/PdfReaderView.behavior.test.tsx`
- Modify if needed: `apps/web/src/views/pdf/PdfReaderView.tsx`

**Step 1: Update reader tests for selection-driven lookup**

Update tests that currently expect click-driven lookup. They should now simulate DOM selection in `PdfJsPage` and assert that `sharedMocks.handleWordClick` receives:

- selected text as the lookup target.
- PDF source metadata (`sourceType: "pdf"`, `sourceId`).
- context that contains the selected page text.

Add a regression test:

- Mouseup with no selection does not open lookup.
- OCR fallback path still renders the image page and scan button.

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx
```

Expected: FAIL until `PdfReaderView` and `PdfJsPage` props match the new selection behavior.

**Step 2: Adjust `PdfReaderView` only where necessary**

Keep `handlePdfTextLookup` as the bridge into `useWordExplainer`. It should accept selected words or phrases from `PdfJsPage` without assuming a single word.

Rules:

- Preserve PDF lookup metadata.
- Do not create Sentence Study or review queue behavior.
- Keep current page progress writes unchanged.
- Keep OCR manual current-page behavior unchanged.

**Step 3: Verify**

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx
```

Expected: PASS.

---

## Task 4: Add Text-Layer CSS Without Blocking Selection

**Files:**
- Modify: `apps/web/src/views/pdf/PdfJsPage.tsx`
- Modify if needed: `apps/web/src/index.css` or the existing app CSS file that owns view-level styles
- Test: `apps/web/src/views/pdf/PdfJsPage.behavior.test.tsx`

**Step 1: Add CSS expectations**

Add test assertions:

- `.textLayer` exists above the canvas.
- Text spans are not `aria-hidden`.
- SVG overlay has `pointer-events: none`.
- Text layer is selectable and not covered by an interactive element.

**Step 2: Add minimal PDF.js-compatible text layer styles**

Use the PDF.js viewer model:

- Position text layer absolutely over the canvas.
- Set text color transparent or very low opacity, but leave text selectable.
- Preserve `::selection` so browser selection is visible enough to users.
- Do not set `pointer-events: none` on the text layer.
- Keep overlay above or below the text layer only if it does not block selection; preferred order is canvas, text layer, non-interactive overlay.

If importing official PDF.js text-layer CSS is feasible from `pdfjs-dist`, prefer that. Otherwise keep a scoped `.lumora-pdf-text-layer` CSS block in app CSS.

**Step 3: Verify**

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- PdfJsPage.behavior.test.tsx
```

Expected: PASS.

---

## Task 5: Desktop Chrome Verification

**Files:**
- No source changes unless verification finds a bug.

**Step 1: Run focused checks**

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- PdfJsPage.behavior.test.tsx PdfReaderView.behavior.test.tsx pdfDocumentLoader.behavior.test.ts
pnpm --filter @lumoralingo/web typecheck
```

Expected: all pass.

**Step 2: Verify live behavior in Chrome**

Open:

```text
http://localhost:5173/pdf/local-book-3e5366b71287123e
```

Verify:

- PDF page renders through PDF.js.
- Dragging over `byte pair encoding` creates visible browser selection.
- Mouseup after selecting `pair` opens lookup for `pair`.
- Mouseup after selecting `byte pair encoding` opens phrase lookup for the full phrase.
- Single click in blank/page space does not open lookup.
- Study highlight overlay does not block selection.
- Zoom rerenders canvas, text layer, and overlays in sync.
- Page progress still persists.

Use Chrome DevTools to inspect:

- `.textLayer span` exists.
- `window.getSelection().toString()` returns selected PDF text after drag.
- Overlay SVG has `pointer-events: none`.

---

## Task 6: Mobile Direction Checkpoint

**Files:**
- No mobile implementation in this task unless explicitly requested after Web is stable.
- Reference later: `apps/mobile/`, DOM component file under the mobile PDF feature area if added.

**Step 1: Decide mobile rollout boundary**

After Web behavior is stable, choose one mobile rollout path:

- Mobile web: use the same web reader directly.
- Expo native: create a focused DOM component/WebView wrapper for the PDF reading surface, with native navigation chrome outside it.

Do not attempt pure React Native PDF text selection for this phase.

**Step 2: Future native DOM component contract**

If implementing native mobile later, pass only serializable props into the DOM component:

```ts
type MobilePdfDomProps = {
  sourceId: string;
  documentAssetPath: string;
  initialPageIndex: number;
  accessToken: string;
  backendBaseUrl: string;
  studyWords: string[];
};
```

Expose async callbacks for:

- `onProgress(pageIndex)`
- `onLookup(text, context)`
- `onRequestOcr(pageIndex)`
- `onError(message)`

This keeps PDF.js DOM behavior in the browser context and native app state in React Native.

---

## Final Verification Gate

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- PdfJsPage.behavior.test.tsx PdfReaderView.behavior.test.tsx pdfDocumentLoader.behavior.test.ts
pnpm --filter @lumoralingo/web typecheck
git diff --check
```

If backend files are untouched, backend tests are not required for this change. If any backend PDF contract files are modified, also run:

```powershell
uv run pytest tests/test_pdf_provider_unit.py tests/test_content_bundle_router_unit.py tests/test_app_factory_unit.py -q -k "pdf or configure_cors"
```
