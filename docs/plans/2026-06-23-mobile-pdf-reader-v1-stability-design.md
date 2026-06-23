# Mobile PDF Reader v1 Stability Design

Date: 2026-06-23

## Purpose

This document defines the next implementation target for the mobile PDF reader after the WebView + pdf.js direction switch.

The goal is not to add a new PDF feature set. The goal is to make the current mobile PDF learning flow stable enough to use as the default path without frequent regressions, white screens, authentication failures, lost progress, broken selection, or highlight drift in the supported runtime.

This document supersedes the PoC scope in `docs/plans/2026-06-22-mobile-pdf-webview-reader-strategy.md` for near-term execution, but does not replace its architecture decision. The mainline remains:

```text
apps/mobile /pdf/[itemId]
  -> WebViewPdfReaderScreen
  -> apps/web /mobile-pdf/:itemId
  -> MobilePdfReaderView
  -> pdf.js + ContentAnnotation API
```

## Product Stability Scope

The v1 stability gate covers the complete user journey:

```text
Content library selects PDF
  -> open reader
  -> restore last page progress
  -> read pages
  -> select text
  -> lookup selected text
  -> create highlight
  -> leave and reopen later
  -> continue from saved progress
  -> tap saved highlight
  -> lookup saved highlight
  -> delete saved highlight
```

Any work that does not reduce risk in this journey is out of scope for v1.

## Explicit Non-Goals

Do not add these during v1 stabilization unless a blocking stability issue requires a small supporting change:

- PDF search.
- PDF outline/table of contents.
- OCR searchable PDF.
- Offline PDF reading.
- Materialized annotated PDF export.
- Native PDFKit/PdfRenderer/PDFium mainline.
- Large annotation management panels or batch operations.
- General prose Reading WebView paths.

The old visual/image PDF route may remain as an implementation fallback or debug aid, but it is not the learning-reader mainline.

## Supported Runtime Policy

The initial minimum target is Android WebView around Chrome 97, because that runtime is available on one active test device. A newer Android WebView around Chrome 148 is also part of the comparison matrix.

The reader should not keep expanding polyfills indefinitely. Instead, it should detect whether the runtime supports the minimum learning-reader capability set and choose one of two modes:

```text
Learning mode:
  Reading, progress, text selection, lookup, highlight create/delete/replay.

Read-only mode:
  Reading and progress only. Text selection, lookup, and highlight mutation are disabled with a clear in-reader notice.
```

If a runtime fails the required learning-reader capability checks, the reader should degrade to read-only mode rather than crash, white-screen, or present broken selection/highlight controls.

Read-only mode is a graceful degradation for unsupported WebView capability. It is not a replacement for fixing bugs in supported runtimes.

## Runtime Capability Probe

The WebView reader should compute a small capability record during startup and include it in diagnostics. The record should avoid user content and should be safe to log when diagnostics are enabled.

```ts
type PdfRuntimeCapabilities = {
  userAgent: string;
  pdfjsVersion?: string;
  workerConfigured: boolean;
  hasPromiseWithResolvers: boolean;
  hasPromiseTry: boolean;
  hasUrlParse: boolean;
  hasReadableStreamAsyncIterator: boolean;
  hasArrayBufferTransferToFixedLength: boolean;
  hasTextSelectionApi: boolean;
  hasRangeClientRects: boolean;
  hasIntersectionObserver: boolean;
  hasResizeObserver: boolean;
  backendTextLayerFallbackAvailable: boolean;
  learningModeSupported: boolean;
  readOnlyReason?: PdfReadOnlyReason;
};

type PdfReadOnlyReason =
  | "runtime_missing_pdfjs_feature"
  | "runtime_missing_selection_api"
  | "document_load_failed"
  | "text_layer_unavailable"
  | "auth_unavailable";
```

The exact field list can change during implementation, but the boundary should remain: diagnostics describe runtime and reader behavior, not selected words, highlight text, or PDF body text.

## Diagnostics And Telemetry Switch

Diagnostics are allowed, but must be controlled by an explicit switch.

Recommended controls:

```text
Web env/config:
  VITE_MOBILE_PDF_DIAGNOSTICS=true|false

Mobile env/config:
  EXPO_PUBLIC_MOBILE_PDF_DIAGNOSTICS=true|false
```

Diagnostics should be enabled in development and manual test builds. Production behavior must be configurable and should default to conservative logging unless a release explicitly enables collection.

Allowed diagnostic data:

- Reader route and source id shape, without file path details beyond source id.
- WebView user agent and inferred WebView version.
- Capability probe results.
- Reader mode: learning or read-only.
- PDF lifecycle timings: bootstrap, bundle load, pdf.js document load, first page render, annotation load.
- Error codes and recovery actions.
- Whether backend text-layer fallback was used.
- Page index for progress and render events.

Forbidden diagnostic data:

- Selected text.
- Highlight text.
- Full page text.
- Dictionary lookup text.
- Raw PDF content.
- Access tokens or authorization headers.
- Local filesystem paths that expose user-private names.

## Error Model

The current `PDF_ERROR` message should evolve from a free-form message into an error code plus optional safe details.

```ts
type PdfErrorCode =
  | "AUTH_EXPIRED"
  | "AUTH_UNAVAILABLE"
  | "DOCUMENT_LOAD_FAILED"
  | "PDFJS_WORKER_FAILED"
  | "RUNTIME_UNSUPPORTED"
  | "BUNDLE_LOAD_FAILED"
  | "PROGRESS_LOAD_FAILED"
  | "PROGRESS_SAVE_FAILED"
  | "ANNOTATION_LOAD_FAILED"
  | "ANNOTATION_CREATE_FAILED"
  | "ANNOTATION_DELETE_FAILED"
  | "TEXT_LAYER_FAILED"
  | "BACKEND_TEXT_LAYER_FAILED"
  | "PAGE_RENDER_FAILED";

type PdfReaderError = {
  code: PdfErrorCode;
  sourceId: string;
  pageIndex?: number;
  recoverable: boolean;
  safeMessage: string;
};
```

Recovery policy:

- `AUTH_EXPIRED`: refresh token in RN, resend `SET_AUTH`, retry annotation/document requests where safe.
- `DOCUMENT_LOAD_FAILED` or `PDFJS_WORKER_FAILED`: show retry. If document cannot load, the reader cannot continue.
- `RUNTIME_UNSUPPORTED`: switch to read-only mode if page rendering remains possible.
- `TEXT_LAYER_FAILED`: try backend text-layer fallback.
- `BACKEND_TEXT_LAYER_FAILED`: keep reading available, disable selection/highlight for affected pages if needed.
- `ANNOTATION_CREATE_FAILED`: keep selection state visible and show a concise failure message.
- `ANNOTATION_DELETE_FAILED`: rollback optimistic deletion.
- `PROGRESS_SAVE_FAILED`: do not block reading; log diagnostics when enabled.

## Reader Mode Behavior

### Learning Mode

Learning mode is the normal reader path. It includes:

- PDF document render through pdf.js.
- Page virtualization around the current page.
- Progress restore and debounced progress save.
- Text selection from pdf.js or backend fallback text layer.
- Explicit Lookup action only; passive selection must not open dictionary.
- Highlight creation through `ContentAnnotation` API.
- Saved highlight replay after page render success.
- Saved highlight tap menu with Lookup and Delete.

### Read-Only Mode

Read-only mode keeps the PDF readable when learning interactions cannot be trusted.

It includes:

- PDF document render through pdf.js if available.
- Page virtualization.
- Progress restore/save.
- Clear in-reader notice that selection and highlights are unavailable on this WebView/runtime.

It disables:

- Text selection menu.
- Lookup from selection.
- Highlight create/delete.
- Saved highlight interaction if highlight geometry cannot be safely replayed.

Saved highlights may still be displayed in read-only mode if the page geometry is reliable. If highlight replay cannot be trusted, hide the overlays and explain that annotations are unavailable in this runtime.

## Auth And Navigation Boundaries

The mobile PDF route must remain isolated from ordinary web multi-account initialization.

Requirements:

- `/mobile-pdf/` uses mobile PDF auth initialization only.
- It must not mutate or clear the ordinary web account registry.
- Native-to-Web `SET_AUTH` may update mobile PDF token/base URL storage only.
- In Vite dev on port `5173`, the reader should use same-origin `/api` through proxy rather than direct backend origin.
- WebView navigation must remain allowlisted to the expected `/mobile-pdf/:itemId` URL.
- Auth injection must only run on the allowlisted reader URL.
- Tokens must never be logged in diagnostics.

## Progress Contract

Progress is page-based.

Requirements:

- On open, load PDF bundle, progress, and annotations without letting stale responses from an old source mutate the current reader.
- Restore the saved page after the pdf.js document and page placeholders are ready.
- Save progress with a debounce when the observed current page changes.
- Progress save failure must not interrupt reading.
- Reopening the same PDF should land on the last saved page in both Android 97 and newer WebView runtimes.

## Selection And Highlight Contract

Selection and highlight behavior must stay explicit and deterministic.

Requirements:

- Text selection creates local reader selection state and sends `TEXT_SELECTED` only as an event, not as a lookup request.
- Lookup happens only after the user taps Lookup and the WebView sends `WORD_TAPPED`.
- Creating a highlight normalizes page-local rendered rects into `ContentAnnotation.rects`.
- Newly created highlights include the existing additive PDF metadata where available: `coordinate_space`, `page_box`, `page_width`, `page_height`, `page_rotation`, and `selector.exact`.
- Saved highlights render only after the page has completed its initial canvas/text-layer render.
- Existing highlight tap opens a small menu with Lookup and Delete.
- Delete uses optimistic UI only if rollback is implemented and tested.
- Closing the native dictionary must not clear the active WebView selection/highlight menu by itself.

Annotation v2 fields such as stronger selectors, page hashes, and true PDF user-space quad points are future hardening work. They should not block v1 unless needed to fix a v1 stability bug.

## Backend PDF Stability Contract

The backend must avoid turning one bad page into a full-document failure when the rest of the PDF is usable.

Near-term requirements:

- PDF bundle loading should tolerate per-page metadata failures where possible.
- Page count and available page refs must not silently cause page-index drift.
- If a page cannot render or load text, the reader should receive enough information to show a page-level failure rather than crash the document.
- Backend text-layer extraction failures should not prevent normal PDF page rendering.

The stronger future model is a page status manifest with explicit page states. For v1, only implement the minimal backend changes needed to prevent white screens, 500s, and page drift in the supported journey.

## Test Matrix

### Device Matrix

- Android device with WebView around Chrome 97.
- Android device with WebView around Chrome 148.
- At least one iPhone small-screen device or simulator backed by real WebKit behavior.
- At least one larger iOS form factor when available.

### PDF Fixture Matrix

Use redistributable synthetic fixtures where possible.

- Simple text PDF.
- Multi-line selection PDF.
- PDF with many pages.
- PDF with existing annotations.
- PDF with a page that fails metadata or rendering when feasible.
- PDF with weak or missing text layer, to verify read-only or fallback behavior.

### Journey Tests

Automated tests should cover as much of the journey as practical:

- Open `/mobile-pdf/:itemId` and emit `PDF_READY`.
- Restore progress to a non-zero page.
- Save progress after page change.
- Selection emits `TEXT_SELECTED` but does not trigger lookup.
- Lookup button emits `WORD_TAPPED`.
- Highlight creation posts annotation and replays after reload.
- Existing highlight Lookup emits `WORD_TAPPED`.
- Existing highlight Delete removes annotation and rolls back on failure.
- Unsupported runtime enters read-only mode and hides mutation controls.

Manual device checks remain required for native text selection handles and WebView behavior.

## Rollout Gates

The v1 reader can be considered stable only when these are true:

- The full PDF journey works on Android WebView 97 and the newer Android WebView test device.
- iOS completes the same journey or has documented blocking issues with a mitigation decision.
- Unsupported runtime detection degrades to read-only mode instead of broken learning controls.
- Diagnostics can be enabled and disabled through config.
- No diagnostic payload includes selected text, highlight text, PDF body text, tokens, or private file paths.
- Auth refresh and stale-source handling are covered by tests or manual checklist.
- Saved progress and saved highlights survive reader close/reopen.
- Known backend bad-page behavior does not white-screen the full reader.

## Future Work After v1

These are intentionally deferred:

- Annotation v2 enforcement with `pdf_quad_points`, page hashes, prefix/suffix selectors, and robust rotation/cropBox handling.
- Persistent PDF derivative service for text-layer cache, outline, search index, thumbnails, and page status manifest.
- OCR searchable PDF pipeline for scanned documents.
- Materialized annotated PDF export.
- Offline PDF package and sync.
- Native PDFKit/PdfRenderer/PDFium proof-of-life.

These should be planned only after v1 stability has stopped producing journey-level regressions.
