# PDF Text Layer Selection Design

## Problem

The current PDF reader renders the page to canvas and uses custom text bounding boxes for click lookup. That model can support approximate single-word hit testing, but it is not a real PDF selection model. It does not naturally support mouse drag selection, cross-line phrase selection, sentence selection, copy, mobile selection handles, or browser accessibility behavior.

The intended PDF reading experience should behave like a normal PDF reader: users can drag to select words, phrases, or sentences, then use LumoraLingo actions on the selected text.

## Open-Source Findings

Calibre does not provide a reusable web PDF selection model. In the web UI, PDF reading is mostly delegated to inline PDF opening. Full-text search uses `pdftotext`, and PDF-to-HTML is a conversion pipeline rather than an in-place PDF reader.

The stronger patterns come from other readers:

- Talebook embeds the official PDF.js viewer, inheriting PDF.js text layer, find, selection, and page navigation behavior.
- Foliate keeps native DOM `Range` and `Selection` as the source of truth, then draws annotations with a non-interactive SVG overlayer from `range.getClientRects()`.
- Koodo reads user selections from `document.getSelection()` and uses rendition APIs for highlight coordinates instead of replacing browser selection with custom hit testing.

## Direction

Use PDF.js text layer and browser DOM selection as the primary interaction model. Canvas remains the visual PDF page renderer. The text layer provides real selectable text. SVG overlays are display-only and never own selection or lookup behavior.

This replaces custom bbox click lookup as the core interaction. Single-click or double-click lookup may still exist, but it should derive from a DOM text position or a browser selection, not from manually estimated PDF item rectangles.

## Web Architecture

`PdfJsPage` should become a page surface with three layers:

1. Canvas layer for PDF visual rendering.
2. PDF.js text layer for selectable text spans.
3. Non-interactive SVG overlayer for study highlights, search hits, and saved annotation display.

Selection flow:

- Listen for `selectionchange`/`mouseup` within the active PDF page container.
- Read `window.getSelection()` and validate that the selected range belongs to the PDF text layer.
- Normalize selected text while preserving the original selection text for phrase/sentence lookup.
- If selection is non-empty, open a small action surface or directly invoke the existing WordInspector path based on selection length.
- Clear selection only after the user dismisses the action or completes lookup, not immediately on mouseup.

Lookup flow:

- A selected single token opens word lookup.
- A selected multi-token phrase opens phrase/context lookup.
- Context comes from the containing text layer line/page, not from approximate bbox grouping.
- Optional double-click single-word lookup can use the browser-created selection as the source text.

Highlight flow:

- Study-word highlights should map normalized study words to text-layer text nodes and create DOM `Range`s.
- Render highlight rectangles from `Range.getClientRects()` into the SVG overlayer.
- The overlayer uses `pointer-events: none` so it cannot block dragging or text selection.
- Recompute overlay rectangles after page render, zoom, resize, and text-layer rerender.

## Mobile Feasibility

Mobile web can use the same architecture. Mobile browsers already expose text selection handles for selectable DOM text, so PDF.js text layer is the correct foundation.

Expo native cannot implement the same behavior with pure React Native views. PDF.js text layer depends on DOM, CSS transforms, browser selection, canvas, and text ranges. For native mobile PDF reading, the pragmatic path is to host this PDF reader inside a DOM component/WebView while keeping native app chrome outside it.

Recommended mobile split:

- Native screen owns navigation, account/auth state, safe-area layout, and high-level route params.
- A focused DOM component owns PDF.js rendering, text layer selection, page gestures, zoom, and selection actions.
- Native and DOM communicate through serializable props/callbacks for progress updates, lookup requests, OCR requests, and auth/session data.

This is appropriate because PDF.js is a web-first engine. Rewriting equivalent PDF selection in pure React Native would require a native PDF engine plus selection/highlight bridging per platform, which is much larger and less consistent.

## Fallbacks

Scanned/image-only PDFs do not have a useful PDF.js text layer. They should stay in fallback mode:

- Render the PDF page image/canvas.
- Offer manual current-page OCR.
- After OCR, selected OCR text can be shown in a side panel or temporary text view, but it should not pretend to be native PDF page selection unless OCR geometry is good enough.

PDF loading failure should continue to fall back to the backend-rendered page image path.

## Non-Goals

- Do not add Sentence Study or review queue behavior for PDFs.
- Do not implement whole-document OCR or durable OCR text search in this phase.
- Do not replace the backend PDF asset contract; the existing `document` asset with byte-range support remains valid.
- Do not build a custom selection engine from estimated PDF text item bounding boxes.

## Testing Strategy

- Unit/UI tests for text-layer rendering, selection extraction, phrase selection, and overlayer non-interference.
- Regression tests that dragging over text produces a real `Selection` and does not open single-word lookup prematurely.
- Tests that SVG overlay has `pointer-events: none` and does not contain selectable text.
- Chrome verification for desktop drag selection, double-click word selection, zoom rerender, and page progress.
- Mobile verification should cover mobile web first, then Expo DOM/WebView selection handles on iOS and Android if native PDF reading is enabled.
