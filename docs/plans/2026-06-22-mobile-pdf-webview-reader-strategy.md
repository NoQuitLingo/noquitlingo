# Mobile PDF WebView Reader Strategy

Date: 2026-06-22

## Decision

Mobile PDF highlight should move out of the visual/image reader path and into a dedicated mobile PDF reader backed by WebView + pdf.js.

The current mobile PDF implementation reuses `apps/mobile/src/features/visual-reading/ComicReaderScreen.tsx`. That path treats PDF pages as images, then layers OCR regions and, after the current experiment, saved annotation rectangles on top. This is useful for validating that existing Web-created annotation rectangles can be replayed on mobile, but it should not become the long-term text highlight architecture.

The product target is a learning-grade PDF experience: text selection, dictionary lookup, saved highlights, review integration, cross-device sync, and likely later search/export/annotated PDF support. For that target, PDF highlight should be a PDF reader capability, not a picture reader capability.

## Strategic Inputs

- Product target: PDF is part of the learning loop now, with a possible path to deeper PDF features later.
- WebView tolerance: acceptable if the experience is stable.
- Delivery preference: run a real-device PoC first, then harden the architecture before replacing the current mobile PDF route.

## Existing Code Context

### Web PDF Reader

- `apps/web/src/App.tsx` routes `/pdf/:itemId` to `PdfReaderView`.
- `apps/web/src/views/pdf/PdfReaderView.tsx` loads PDF bundle/progress, loads annotations, creates/deletes highlights, manages saved highlight panels, and uses `WordInspector` for lookup.
- `apps/web/src/views/pdf/PdfJsPage.tsx` uses pdf.js to render canvas + text layer. It captures browser selection with `window.getSelection()` and `Range.getClientRects()`, converts the selection to page-local rects, and replays saved highlights over the rendered page.
- `apps/web/src/api/contentAnnotations.ts` wraps `GET /api/content/annotations`, `POST /api/content/annotations`, and `DELETE /api/content/annotations/{id}`.

### Mobile PDF Reader Today

- `apps/mobile/app/pdf/[itemId].tsx` currently imports `PdfReaderScreen` from `ComicReaderScreen`.
- `apps/mobile/src/features/visual-reading/ComicReaderScreen.tsx` handles comic and PDF through one visual page reader shell.
- `apps/mobile/src/features/visual-reading/comicApi.ts` aliases PDF bundle/progress/OCR to the comic-style visual reading APIs.
- A temporary read-only highlight overlay now loads `GET /api/content/annotations?source_type=pdf&source_id=...` and replays existing Web-created highlight rects over PDF page images. Keep this as a diagnostic/compatibility probe, not the main text highlight path.

### Backend Annotation Model

- `app/models/content/content_annotation_schemas.py` currently accepts only normalized `rects` with values in `0..1`.
- `app/services/content/core/content_annotation_service.py` intentionally supports only `source_type="pdf"` and `annotation_type="highlight"`.
- `app/models/content/content_orm.py` stores `ContentAnnotation.rects` as JSON. There are no `quadPoints`, selector, page box, page rotation, or coordinate-space metadata yet.

### Important Mobile Guardrail

`apps/mobile/src/utils/noExpoAvDependency.test.ts` currently asserts that mobile dependencies do not include `react-native-webview` and that the native Reading path does not reintroduce the old WebView/htmlGenerator reader.

The new PDF WebView reader must be treated as an explicit architecture exception for PDF only. It should not weaken the native Reading renderer boundary. The guardrail should be updated narrowly, with wording that bans WebView for prose Reading while allowing the dedicated PDF reader package/screen.

## Rejected Mainline Options

### Continue Image Reader + Overlay

This is useful for saved-highlight replay validation but is the wrong long-term direction. It forces a picture reader to grow PDF-reader responsibilities: text selection, selection geometry, zoom consistency, page crop/rotation handling, deletion hit targets, search, copy, and annotation semantics.

### `react-native-pdf` As The Answer

Open-source RN PDF viewers are suitable for viewing PDFs, but they do not provide a mature cross-platform API for text selection, selection rects/quadPoints, and highlight annotation lifecycle. Replacing the current visual reader with such a viewer would still leave the hard annotation work to us.

### Immediate Native PDF Module

iOS PDFKit and newer Android PDF APIs are promising, but a cross-platform native reader would require custom native UI, selection bridges, annotation rendering, Android API-level fallback strategy, and Expo development-build maintenance. This is a longer-term path, not the fastest reliable validation path.

### Materialized Annotated PDF First

Server-side materialized annotated PDFs are attractive later, especially for export and avoiding client replay bugs, but they add cache invalidation, per-user PDF variants, annotation revisioning, and PDF-writing complexity. Do this after WebView/pdf.js validates the product interaction.

## Recommended Architecture

Create a dedicated mobile PDF reader powered by a mobile-specific Web route inside a React Native WebView.

```text
apps/mobile
  app/pdf/[itemId].tsx
    -> WebViewPdfReaderScreen

apps/web
  /mobile-pdf/:itemId
    -> MobilePdfReaderView

pdf reader core, initially inside apps/web/src/views/pdf
  -> pdf.js document loading
  -> page rendering
  -> text layer selection
  -> highlight create/delete/replay
  -> bridge adapters
```

Do not embed the current desktop `PdfReaderView` unchanged. Build a mobile route that reuses core loading, selection, and annotation logic, but has mobile-specific layout, touch toolbar, and bridge behavior.

## PoC Scope

The first milestone is a real-device PoC, not a production replacement.

### Include

- Add a dedicated `WebViewPdfReaderScreen` behind an experiment flag or separate route path.
- Add `react-native-webview` as an explicit PDF-only dependency exception.
- Add a Web route such as `/mobile-pdf/:itemId`.
- Load the same source id shape as Web: `pdf:{itemId}:0`.
- Open backend-served PDFs through pdf.js inside WebView.
- Support text selection in the WebView reader.
- Create highlight through the existing annotation API.
- Delete highlight through the existing annotation API.
- Replay saved highlights after reload.
- Send lookup/selection/page events to React Native with `postMessage`.
- Exercise on iOS and Android real devices if available; Android alone is not enough for a product decision.

### Exclude

- Replacing the current `/pdf/[itemId]` route by default.
- OCR fallback.
- Materialized annotated PDF.
- Native PDFKit/PdfRenderer implementation.
- Full offline PDF cache integration.
- Full mobile visual polish beyond the interactions needed for validation.

## WebView Bridge Contract

RN should own navigation, account/runtime binding, native dictionary surfaces, and any app-level chrome. The WebView PDF reader should own PDF rendering, text selection, highlight geometry, annotation create/delete, and page scrolling.

Initial message contract:

```ts
type PdfReaderToNativeMessage =
  | {
      type: "PDF_READY";
      sourceId: string;
      title?: string;
      pageCount: number;
    }
  | {
      type: "PAGE_CHANGED";
      sourceId: string;
      pageIndex: number;
    }
  | {
      type: "TEXT_SELECTED";
      sourceId: string;
      pageIndex: number;
      text: string;
      rects: NormalizedRect[];
      quadPoints?: PdfQuadPoint[];
    }
  | {
      type: "WORD_TAPPED";
      sourceId: string;
      pageIndex: number;
      text: string;
      context?: string;
    }
  | {
      type: "HIGHLIGHT_CREATED";
      annotation: ContentAnnotation;
    }
  | {
      type: "HIGHLIGHT_DELETED";
      annotationId: number;
    }
  | {
      type: "PDF_ERROR";
      sourceId: string;
      message: string;
    };
```

Native-to-Web messages should be similarly typed:

```ts
type NativeToPdfReaderMessage =
  | { type: "SET_AUTH"; accessToken: string | null; baseUrl: string }
  | { type: "GO_TO_PAGE"; pageIndex: number }
  | { type: "REFRESH_ANNOTATIONS" }
  | { type: "SET_THEME"; colorScheme: "light" | "dark" };
```

All bridge payloads must be validated before use. WebView-origin messages should be ignored unless they match the expected schema and source id.

## Annotation Data Model Direction

Keep existing `rects` for compatibility, but evolve the API toward PDF-native highlight semantics.

Current minimum:

```ts
type ContentAnnotation = {
  id: number;
  user_id: string;
  source_type: "pdf";
  source_id: string;
  annotation_type: "highlight";
  page_index: number;
  text: string;
  rects: NormalizedRect[];
  color: "yellow" | "green" | "blue" | "pink" | "purple";
  created_at: string;
  updated_at: string;
};
```

Target additive shape:

```ts
type ContentAnnotation = {
  // existing fields remain
  rects: NormalizedRect[];

  coordinate_space?: "page_normalized_top_left_v1" | "pdf_user_space_v1";
  page_box?: "cropBox" | "mediaBox";
  page_width?: number;
  page_height?: number;
  page_rotation?: 0 | 90 | 180 | 270;

  pdf_quad_points?: PdfQuadPoint[];

  selector?: {
    kind: "pdf-text-range";
    exact: string;
    prefix?: string;
    suffix?: string;
    page_text_hash?: string;
    start_offset?: number;
    end_offset?: number;
  };
};
```

`rects` remain the cross-version display fallback. `pdf_quad_points` and selector fields are needed so future pdf.js, PDFKit, PdfRenderer, PDFium, and materialized annotated PDF paths are not locked to simple rectangle overlays.

## Implementation Phases

### Phase 0: Keep The Probe

Keep the mobile visual-reader saved-highlight overlay as a temporary coordinate probe. Do not add mobile text selection to that path.

Exit criteria:

- Web-created highlights visibly replay on mobile image pages well enough to confirm current rect semantics.
- Any observed drift is documented as coordinate-contract evidence for the new reader, not as a reason to expand the image reader.

### Phase 1: WebView/pdf.js PoC

Build a separate mobile PDF reader entry and validate the core interaction on devices.

Exit criteria:

- PDF opens from authenticated backend content endpoints.
- Text can be selected in WebView on at least one target platform.
- Create/delete/reload saved highlight works through the existing annotation API.
- RN receives page and lookup messages.
- WebView scrolling/selection does not fight an outer RN scroll container.

Decision gate:

- If text selection is acceptable, move to Phase 2.
- If text selection is unusable on target devices, reassess native PDF SDK/module or server text-layer options before investing further.

### Phase 2: Mobile Reader Architecture Hardening

Extract PDF reader core from the desktop Web route enough to share behavior without sharing desktop UI.

Work items:

- Separate pdf.js document/page rendering from desktop chrome.
- Add mobile toolbar and selection menu.
- Add typed bridge adapters.
- Add source id/account/base URL initialization for WebView.
- Narrowly update the mobile WebView guardrail to allow this PDF-only reader.
- Add tests for bridge parsing, annotation API calls, and route gating.

### Phase 3: Annotation Contract Upgrade

Add migration-backed nullable metadata fields for coordinate space, quad points, page box/rotation, and selector.

Work items:

- Backend schema and Alembic migration.
- Pydantic model updates.
- API client type updates.
- Web pdf.js creation path emits `rects` plus `pdf_quad_points` when available.
- Mobile WebView reader emits and persists the same shape.
- Existing annotations remain valid through `rects`.

### Phase 4: Replace Mobile PDF Route

Switch `apps/mobile/app/pdf/[itemId].tsx` from the visual reader to the dedicated WebView reader after Phase 1 and Phase 2 pass.

Keep an internal fallback route to the visual reader until rollout stabilizes.

### Phase 5: Materialized Annotated PDF, If Needed

Only after the WebView reader is validated, consider server-side materialization:

```text
ContentAnnotation -> user-private annotated PDF cache -> pdf.js/PDFKit/PdfRenderer annotation layer
```

This should use a cache key such as `source_id + user_id + annotation_rev` and must not mutate the original PDF.

## Risks And Mitigations

### Touch Selection In WebView

Risk: pdf.js text selection may behave inconsistently on mobile touch devices.

Mitigation: Phase 1 is explicitly a real-device PoC. Do not commit to replacement before selection is tested.

### WebView Dependency Boundary

Risk: Reintroducing WebView could weaken the native mobile Reading architecture.

Mitigation: Permit WebView only under the dedicated PDF reader path. Keep prose Reading native-first.

### Authentication And Asset URLs

Risk: WebView must access the same authenticated backend assets and annotation APIs as native mobile.

Mitigation: Pass runtime base URL and token explicitly. Reuse centralized asset URL behavior where possible; do not hardcode `/api/...` asset paths in the WebView shell.

### Duplicate Reader Logic

Risk: Desktop Web PDF and mobile WebView PDF drift.

Mitigation: Extract core pdf.js loading, annotation mapping, and persistence helpers. Keep UI chrome separate.

### Annotation Model Churn

Risk: Adding quad points and selectors too early can slow PoC.

Mitigation: PoC can use existing `rects`; Phase 3 adds additive nullable fields before production replacement.

## Verification Plan

PoC verification should include:

- Open a born-digital PDF on Android and iOS devices.
- Select one word, one line, and multi-line text.
- Create highlight, reload, confirm highlight persists.
- Delete highlight, reload, confirm it is gone.
- Tap selected word or bridge lookup event into RN dictionary surface.
- Rotate device and confirm page/highlight behavior.
- Test scroll and pinch interactions for gesture conflicts.
- Test token expiry or account switch behavior if WebView remains open.

Automated checks should include:

- Web unit tests for selection-to-annotation mapping.
- Web bridge message validation tests.
- Mobile tests for WebView route gating and message handling.
- Backend tests for new annotation fields once Phase 3 starts.

## Open Questions

- Should Phase 1 use the existing desktop `PdfReaderView` with mobile flags, or a new `MobilePdfReaderView` that imports shared lower-level helpers?
- Should annotation creation happen inside WebView directly, or should WebView emit selection data and RN call the annotation API? Initial recommendation: WebView creates/deletes annotations because it already owns PDF geometry and can refresh its own annotation state.
- How should WebView receive auth refreshes during long reading sessions?
- Should the PoC route be hidden behind a local feature flag, a remote user setting, or a separate debug route?
- Which device/browser WebView combinations define the minimum acceptable text-selection behavior?

## Recommended Next Step

Implement Phase 1 as a narrowly scoped PoC in a separate route, without replacing the existing mobile PDF route. The PoC should answer one question: can WebView + pdf.js provide stable enough touch text selection and highlight CRUD on real mobile devices to become the production PDF reader path?
