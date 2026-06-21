# PDF Selection Actions And Persistent Highlight Design

## Problem

The PDF.js reader currently treats a valid text selection as an immediate lookup request. That is too eager for a PDF reader. Users expect to select text first, then choose an action such as dictionary lookup, highlight, copy, or another future operation.

The PDF reader also needs user-created highlights that persist across sessions. These highlights must stay separate from Sentence Study, review queues, and automatic unfamiliar-word highlighting.

## Goals

- Show a selection action menu after the user selects PDF text.
- Do not open lookup automatically on selection.
- Let the user explicitly choose lookup, persistent highlight, or copy.
- Support multiple manual highlight colors in the first version.
- Support deleting an existing highlight.
- Persist PDF highlights on the backend and restore them when the PDF opens again.
- Keep PDF annotations out of Sentence Study and review queue flows.

## User Interaction

When a user selects text in the PDF.js text layer, `PdfJsPage` reports a selection payload instead of calling lookup directly. `PdfReaderView` renders a compact floating action menu near the selection.

Initial actions:

- `Lookup`: opens the existing `WordInspector` with PDF provenance.
- `Highlight`: opens a small color choice surface and creates a persistent highlight with the selected color.
- `Copy`: copies the selected text to the clipboard.
- `Remove highlight`: appears when the active selection or clicked highlight maps to an existing highlight.

Dismissal behavior:

- Clicking outside the menu and selection closes the menu.
- Pressing `Escape` closes the menu and clears the selection.
- Changing page, zoom, source, or fallback mode closes the menu and clears the selection.
- Completing `Lookup`, `Highlight`, `Copy`, or `Remove highlight` closes the menu. Lookup may keep the selected text visible until the inspector opens, but it must not trigger from selection alone.

## Selection Payload

`PdfJsPage` should emit a structured selection payload:

```ts
type PdfTextSelection = {
  text: string;
  context: string;
  pageIndex: number;
  pageNumber: number;
  menuAnchor: { left: number; top: number };
  rects: Array<{
    left: number;
    top: number;
    width: number;
    height: number;
  }>;
};
```

The rects are measured against the rendered PDF page viewport, not the browser window. This keeps the payload independent from scroll position and lets the view normalize coordinates before saving.

Selections that cross PDF pages may still support lookup and copy, but persistent highlight should be disabled for the first version. The menu should show a short disabled reason such as `Highlight one page at a time`.

## Persistent Annotation Model

Add a backend-owned annotation model with a generic name, but expose only PDF highlights in this phase.

Recommended table: `content_annotations`.

Core fields:

- `id`: primary key.
- `user_id`: owner.
- `source_type`: initially `pdf`.
- `source_id`: full content source id, for example `pdf:local-book-...:0`.
- `annotation_type`: initially `highlight`.
- `page_index`: zero-based PDF page index.
- `text`: selected text as displayed to the user.
- `rects`: JSON list of normalized page rects.
- `color`: one of the supported highlight color ids.
- `created_at`, `updated_at`.

Rect format:

```json
{
  "left": 0.123,
  "top": 0.456,
  "width": 0.2,
  "height": 0.018
}
```

Coordinates are normalized by current rendered page width and height. On render, the frontend multiplies them by the current viewport size. This keeps highlights stable across zoom changes and device pixel ratios.

## API Contract

Add a small content annotation API under the content boundary.

```http
GET /api/content/annotations?source_type=pdf&source_id=pdf:local-book-...:0
POST /api/content/annotations
DELETE /api/content/annotations/{annotation_id}
```

`GET` returns annotations for the authenticated user and source. The first version may return all annotations for the source because PDF documents are page-count scale, but the router can accept an optional `page_index` later if needed.

`POST` validates:

- The user is authenticated.
- `source_type` is `pdf`.
- `source_id` belongs to an accessible PDF source.
- `annotation_type` is `highlight`.
- `page_index` is within the PDF page count when known.
- `text` is non-empty after trimming.
- `rects` is non-empty and each normalized value is finite and within a reasonable page range.
- `color` is one of the supported color ids.

`DELETE` validates ownership and removes only the target user's annotation.

## Highlight Colors

First version supports multiple manual colors. Use stable color ids rather than raw CSS values in persisted data.

Suggested ids:

- `yellow`
- `green`
- `blue`
- `pink`
- `purple`

The frontend maps ids to token-aware colors. The backend validates ids but does not need to know presentation values.

## Frontend Rendering

Saved highlights render in the existing non-interactive SVG overlayer. They must not interfere with native text selection.

Rendering rules:

- `pointer-events: none` stays on the SVG highlight shapes.
- Saved highlights use color-specific fills with restrained opacity.
- Manual saved highlights are visually distinct from text selection.
- Automatic unfamiliar-word highlights remain disabled on the PDF.js primary path.

The PDF.js text layer remains the source of selection truth. The saved annotation overlay is display-only.

## Removing Highlights

First version should support deletion.

Recommended behavior:

- If the user selects text that overlaps one or more saved highlights, show `Remove highlight` in the action menu.
- If exactly one saved highlight is selected, delete that annotation.
- If multiple saved highlights overlap the selection, delete all selected highlights after a lightweight confirmation or show a small submenu listing colors/text snippets. The minimal first version can delete all overlapping selected highlights.

The delete operation is optimistic in the UI, with rollback if the backend request fails.

## Error Handling

- If annotation loading fails, the reader remains usable and shows no saved highlights for that source.
- If highlight creation fails, keep the selection menu open and show a compact error near the menu.
- If deletion fails, restore the removed highlight and show a compact error.
- If clipboard copy fails, keep the menu open and show a compact error.
- If PDF.js falls back to backend-rendered page images, hide manual highlight creation because image fallback does not provide reliable text-layer rects.

## Non-Goals

- No Sentence Study records for PDF highlights.
- No review queue items for PDF highlights.
- No `/api/review/create` calls.
- No notes, tags, highlight search, exports, or annotation sidebar in this phase.
- No durable OCR-image highlight model in this phase.
- No automatic unfamiliar-word highlighting on the PDF.js primary path.

## Testing Strategy

Backend tests:

- Annotation model validation for PDF highlight payloads.
- Authenticated create/list/delete flow.
- Ownership checks for delete.
- Rejection of unsupported source types, annotation types, colors, empty text, and invalid rects.
- Guardrail that PDF annotation APIs do not create review items or Sentence Study records.

Frontend tests:

- PDF text selection opens an action menu and does not call lookup automatically.
- `Lookup` calls the existing lookup handler with PDF provenance.
- `Highlight` posts normalized rects and renders the saved colored overlay.
- Saved highlights load and render after opening a PDF.
- `Remove highlight` deletes an overlapping saved highlight.
- `Copy` writes selected text to the clipboard without lookup.
- Escape, page change, and zoom dismiss the menu and clear selection state.
- Fallback image mode does not show highlight creation.

Manual Chrome verification:

- Select a word, phrase, and multi-line passage on a real PDF page.
- Confirm no lookup opens until `Lookup` is clicked.
- Create highlights in multiple colors, refresh, and confirm they persist.
- Delete a highlight, refresh, and confirm it stays deleted.
- Zoom in/out and confirm saved highlights remain aligned.
- Confirm the SVG overlay does not block native text selection.
