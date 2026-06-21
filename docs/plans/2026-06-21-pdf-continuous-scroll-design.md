# PDF Continuous Scroll Design

## Goal

Add a full continuous scrolling mode to the web PDF reader while keeping the existing page-by-page mode. The reader should feel closer to a mature PDF tool: users can switch modes, scan pages from a left thumbnail rail, and use a right highlight tab to review and jump to saved highlights.

## Non-Goals

- Do not add Sentence Study or review queue behavior for PDFs.
- Do not change the backend annotation schema unless existing normalized page rects are insufficient.
- Do not render every PDF page at once for large documents.
- Do not make OCR whole-document or durable search text. OCR remains current-page/manual.
- Do not replace the existing page mode.

## Reader Modes

The header gets a compact segmented control with two modes:

- `Page`: current single-page behavior, including bottom floating page navigation and guarded side gutters.
- `Scroll`: vertical continuous reading, with native scrolling through PDF pages.

Switching modes preserves the current page. In page mode, `pageIndex` controls the rendered page. In scroll mode, the most visible page controls `pageIndex`, page labels, progress persistence, active thumbnail state, and active highlight grouping.

## Continuous Rendering

Continuous mode renders a vertical list of page slots. To avoid memory spikes on long PDFs, only pages near the viewport mount full `PdfJsPage` instances. Distant pages remain measured placeholders that preserve scroll geometry.

The first version should use a simple bounded window around the active page, for example current page plus or minus three pages. This is enough for natural scrolling while avoiding hundreds of active canvases and text layers. The window can expand later if trace data shows blanking during fast scroll.

Each mounted page reuses `PdfJsPage`, so text selection, lookup, copy, manual highlights, saved highlight deletion, and PDF.js textLayer behavior stay consistent across modes.

## Progress And Page Sync

In scroll mode, an `IntersectionObserver` watches page slots in the reader viewport. The page with the strongest visible ratio becomes the active page.

Active page changes should:

- Update `pageIndex` and the header label.
- Persist PDF progress using the existing page anchor contract.
- Highlight the matching thumbnail.
- Highlight the matching group in the right-side highlight tab.

Progress writes should continue using the existing `putPdfProgress` path and tolerate failures without interrupting reading.

## Left Thumbnail Rail

Desktop and large screens show a left rail with page thumbnails. Thumbnails use existing `pages/{index}` image assets first instead of extra PDF.js canvas renders. This keeps the rail cheap and works for PDFs that already have fallback page images.

Clicking a thumbnail jumps to the page:

- In page mode, it calls the same page navigation path as typed page jumps.
- In scroll mode, it scrolls the corresponding page slot into view.

The active page thumbnail is visually marked. The rail should be narrow and scannable, not a card-heavy panel.

## Right Highlight Tab

Desktop shows a right-side `Highlights` tab that can collapse and expand. Expanded state lists saved highlights grouped by page. Each item shows color, text snippet, and page number.

Clicking a highlight:

- Jumps to that page.
- In scroll mode, scrolls the page slot into view.
- Briefly emphasizes the saved highlight on the rendered page if it is mounted.

If there are no highlights, the panel shows a compact empty state. Highlight creation and deletion still happen through the existing selection menu on the page.

## Mobile Layout

Mobile keeps the reading viewport full width. The side panels become drawer-style controls opened from compact header buttons:

- `Pages`: thumbnail list drawer.
- `Highlights`: highlight list drawer.

Drawers must not cover the selection menu while it is active. Opening a drawer should clear active text selection/highlight menus if needed.

## Fallback And Errors

If PDF.js document loading fails, scroll mode should be disabled or show the existing fallback limitation message. The fallback image renderer remains page-mode-first because it lacks real multi-page text selection.

If thumbnail assets fail, the thumbnail rail can show page-number placeholders. This must not block reading.

## Testing

Focused web tests should cover:

- Mode toggle preserves current page.
- Page mode keeps existing navigation behavior.
- Scroll mode renders multiple page slots and mounts only nearby PDF.js pages.
- Most visible page updates the active page and progress path.
- Thumbnail click jumps to a page in both modes.
- Highlight tab expands/collapses and jumps to a saved highlight.
- Mobile drawers open and close without breaking selection menu behavior.
- PDF.js load failure prevents or limits scroll mode predictably.
