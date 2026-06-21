# PDF Reading Design

## Goal

Add PDF as a first-class reading content type while preserving original PDF layout and the familiar PDF reading interaction model. PDF does not support Sentence Study in this phase.

The first version should support two PDF classes:

- Text-layer PDFs: PDF.js-based page reading with native-like text selection, shared study word highlights, and lookup behavior.
- Image/scanned PDFs: page-based reading with manual current-page OCR lookup.

Public v1 should not expose PDF as generally supported until all three user-visible capabilities are present: PDF.js-based page reading with progress, text-layer lookup/highlights for text PDFs, and manual current-page OCR for scanned/image PDFs. Engineering can land these as separate milestones behind internal gates.

The primary user experience must be a normal PDF reader with LumoraLingo learning tools attached. Backend-rendered page images with custom transparent token overlays are acceptable only as thumbnails, OCR input, or emergency fallback, not as the default web reading surface.

## Non-Goals

- No Sentence Study support for PDF.
- No EPUB conversion path for PDF reading.
- No whole-document automatic OCR in the first phase.
- No document reflow or EPUB-like text reader in the first phase.
- No merging PDF into the comic source type.
- No Sentence Study records, sentence review items, sentence anchors, or `/api/review/create` flows from PDF lookup.

## Source Type And Protocol

Introduce `pdf` as a new `SourceType` and content `source_type`.

Stable identifiers:

- Source type: `pdf`
- Source id: `pdf:{item_id}:0` for the first phase
- Document asset path: `document`
- Fallback/OCR page asset path: `pages/{index}`
- Progress anchor: `{ kind: "page", index }`
- OCR target: `{ kind: "page", id: "{index}", index }`

PDF should share page-backed infrastructure with Comic where appropriate, but provider identity stays separate. Comic pages come from archive image entries; PDF pages come from PDF rendering and optional text-layer geometry.

Local PDFs remain part of the Reading shelf user journey. Users should see a PDF as a fixed-layout book in the existing Reading library, not as a Comic/Visual Reading item and not as a separate top-level collection. The only first-phase mode is Reading; Sentence Study is hidden or disabled.

### Catalog Shape

`GET /api/content/catalog/pdf` returns indexed PDF items:

```json
{
  "source_type": "pdf",
  "items": [
    {
      "id": "pdf-item-id",
      "filename": "local/or/scoped/name.pdf",
      "title": "Display Title",
      "page_count": 120,
      "source_format": "pdf",
      "thumbnail_url": "/api/content/asset?..."
    }
  ]
}
```

### Unit Shape

`GET /api/content/units/pdf/{item_id}` returns one page-progress unit in the first phase:

```json
{
  "source_type": "pdf",
  "item_id": "pdf-item-id",
  "title": "Display Title",
  "total_units": 1,
  "toc": [],
  "units": [
    {
      "index": 0,
      "title": "Display Title",
      "source_id": "pdf:pdf-item-id:0",
      "sentence_count": 0,
      "progress_total": 120,
      "content_profile": "fixed_layout",
      "progress_unit": "page",
      "capabilities": {
        "sentence_study": false
      }
    }
  ]
}
```

### Bundle Shape

`GET /api/content/bundle?source_id=pdf:{item_id}:0` returns document metadata and page refs. The web reader should use the access-controlled PDF document asset with PDF.js for primary rendering. Image blocks may be included only for fallback/shared renderer compatibility.

```json
{
  "id": "pdf:pdf-item-id:0",
  "source_type": "pdf",
  "title": "Display Title",
  "full_text": "",
  "metadata": {
    "filename": "local/or/scoped/name.pdf",
    "content_profile": "fixed_layout",
    "progress_unit": "page",
    "page_count": 120,
    "document_asset_path": "document",
    "page_refs": [
      {
        "page_id": "pdf:pdf-item-id:0#p0",
        "index": 0,
        "source_id": "pdf:pdf-item-id:0",
        "kind": "pdf_page_render",
        "media_type": "image/png",
        "asset_path": "pages/0",
        "width": 1224,
        "height": 1584
      }
    ]
  },
  "highlights": [],
  "study_highlights": [],
  "blocks": []
}
```

### Asset Rules

`GET /api/content/asset?source_id=pdf:{item_id}:0&path=document` returns the original PDF bytes through the same indexed-item access checks as bundle reads. The endpoint should support HTTP Range requests so PDF.js can stream large documents.

`GET /api/content/asset?source_id=pdf:{item_id}:0&path=pages/{index}` returns a rendered page image only for fallback rendering, thumbnails, and OCR input.

Rules:

- `path` must be an opaque page asset path from `metadata.page_refs`.
- `document` is the only opaque document asset path for PDF.js.
- Clients must not send raw PDF paths, page labels, local filesystem paths, or provider-private identifiers.
- Page index must be non-negative and less than page count.
- Raw PDF document responses must require auth, preserve indexed-item access checks, support Range where possible, use private cache headers, and avoid leaking filesystem paths.
- Fallback page render scale, output pixels, output bytes, and render time must be bounded.
- Fallback render cache keys must include the indexed item identity, source checksum/fingerprint, page index, render scale, and renderer version.

### Progress Shape

PDF progress accepts page anchors only:

```json
{
  "source_type": "pdf",
  "source_id": "pdf:pdf-item-id:0",
  "anchor": {
    "kind": "page",
    "index": 12
  }
}
```

Sentence anchors must be rejected. PDF reading activity may be recorded only as `mode="reading"`; Sentence Study activity is not valid. Final-page progress marks the PDF unit completed, but completion does not create a review queue item.

## Content Profiles

PDF units should advertise page-based progress and a layout-preserving profile.

Recommended metadata:

- `content_profile`: `fixed_layout` for image-only or fixed page reading, `mixed` when text-layer data is available
- `progress_unit`: `page`
- `metadata.page_refs`: one entry per page, with opaque `asset_path` values such as `pages/0`
- `metadata.capabilities.pdf_text_layer`: advertises text-layer availability
- `metadata.text_layer.pages`: contains page geometry, spans, and token geometry
- `metadata.capabilities.ocr`: describes manual current-page OCR support

## Backend Design

Add a PDF provider under `app/services/content_providers/pdf/` and register it in the content service.

Provider responsibilities:

- Resolve local and downloaded PDF item references safely.
- Read page count, page dimensions, and lightweight metadata.
- Serve original PDF bytes through an access-controlled opaque document asset endpoint with Range support.
- Render page images through a bounded asset endpoint only for thumbnails, OCR input, and fallback.
- Build a `ContentBundle` that keeps document/page refs and capabilities without requiring full-document text extraction before first render.

PDF item resolution must go through indexed, access-controlled source items. No endpoint should accept a client-supplied raw filesystem path.

Document and page asset guardrails:

- Document bytes must be resolved only through indexed source items and must never expose raw filesystem paths.
- Document asset serving should support `Range`, `Accept-Ranges`, `Content-Range`, controlled size limits, and private cache headers.
- PDF.js worker, CMap, and standard font assets must be version-aligned and served by the web build.

Fallback page rendering guardrails:

- Clamp render scale/DPI to a small allowed set for v1.
- Reject pages whose rendered dimensions exceed the configured pixel limit.
- Reject or downscale responses that exceed the configured byte limit.
- Enforce render timeouts and controlled errors.
- Store rendered page cache entries under a backend-owned cache root.
- Invalidate cache entries by source checksum/fingerprint and renderer version.

The existing local book library already detects `pdf` and can render a first-page cover through `pypdfium2`. The unsupported PDF status should move from a terminal state to an indexable PDF state. Server-side rendering remains useful for cover/thumbnail and OCR input, but it should not be the primary web reader path.

Indexing responsibilities:

- Add a PDF content indexer separate from the EPUB indexer.
- Store one active `SourceItemUnit` per PDF in phase one.
- Set `source_type="pdf"`, `source_id="pdf:{item_id}:0"`, `progress_unit="page"`, and `progress_total=page_count`.
- Preserve source format metadata as `pdf`.

Routing responsibilities:

- Extend `/api/content/catalog/{source_type}` for `pdf`.
- Extend `/api/content/units/{source_type}/{item_id}` for `pdf`.
- Extend `/api/content/bundle` for `pdf` source ids.
- Extend `/api/content/asset` for PDF page assets.
- Extend content progress and activity validation to allow `pdf` page progress.

## Text-Layer Highlight And Lookup

Text-layer PDFs should preserve the original page layout and familiar PDF interaction model. The web client should render pages with PDF.js canvas plus PDF.js textLayer, then attach LumoraLingo lookup and highlight behavior to that textLayer.

Expected behavior:

- Word detection runs against PDF.js textLayer text for visible pages.
- Phrase detection is best-effort and should not cause individual stop words to be highlighted by splitting phrases into words.
- Highlight sets use the same learning concepts as EPUB, but rendering should not block native text selection.
- Selection or clicks on PDF.js textLayer text use the existing dictionary/lookup pipeline with `source_type="pdf"` provenance.
- PDF lookup should not create Sentence Study records.

For v1, collocation and phrase highlighting are best-effort and should not be release blockers. The required shared behavior is study word highlighting, selection/click lookup, and Mark as known.

Backend-provided text-layer geometry may be retained for diagnostics, OCR alignment, or fallback, but it must not be the default web selection model when PDF.js textLayer is available. Estimated geometry must never drive direct word taps or persistent highlights.

Minimum text-layer shape:

```json
{
  "page_index": 0,
  "coordinate_space": {
    "width": 1224,
    "height": 1584,
    "unit": "pixel",
    "origin": "top_left"
  },
  "spans": [
    {
      "id": "p0-s0",
      "text": "Original span text",
      "reading_order": 0,
      "bbox": { "x": 120, "y": 240, "width": 360, "height": 24 },
      "tokens": [
        {
          "id": "p0-s0-t0",
          "text": "Original",
          "normalized": "original",
          "bbox": { "x": 120, "y": 240, "width": 92, "height": 24 }
        }
      ]
    }
  ]
}
```

Lookup context can be page/span text rather than a sentence. Text-layer ids are not sentence ids and must not be used as Sentence Study anchors.

## Scanned PDF OCR

Scanned or image-only PDFs should use manual current-page OCR only in the first phase.

Implementation direction:

- Generalize Content OCR target resolution from comic-only to page-backed providers.
- Accept `pdf:{item_id}:0` with `target.kind="page"`.
- Render or reuse the page image as OCR input.
- Return OCR geometry in original rendered page pixel coordinates.
- Use OCR token chooser or trusted provider word geometry for lookup.

PDF OCR jobs remain unsupported in v1. `/api/content/ocr/jobs` stays Comic-only until whole-document PDF OCR has a separate design.

User-visible OCR states should match the existing Content OCR mental model: checking, scanning, ready, no text, unavailable/disabled, and failed. OCR unavailable must explain that the configured provider is disabled or unavailable.

Whole-document OCR and document-structured OCR are deferred. The protocol should leave room for a later layout-preserving document model without changing page ids or progress semantics.

OCR output in v1 is current-page scoped. It is not a durable document text model, not whole-document search text, and not a Sentence Study source. If OCR output is cached, its coordinate space must be explicit and transformable to the active PDF.js viewport, including scale, rotation, and crop-box handling. Page indexes are zero-based in `pages/{index}`, progress anchors, and OCR targets; PDF.js one-based page numbers must be converted at the UI boundary.

## Web Client

Add a PDF.js-first reader experience that preserves page layout and standard PDF interactions.

First-phase behavior:

- PDF shelf items open instead of showing unsupported messaging.
- Reader supports lazy page rendering, page navigation, zoom, text selection, and page progress.
- Text-layer PDFs support selection/click lookup through PDF.js textLayer.
- Study word highlights are rendered as a non-blocking overlay aligned to PDF.js textLayer geometry.
- Image-only pages expose a manual OCR action for the current page.
- Sentence Study entry points are hidden or disabled for PDF.

PDF lookup may log provenance and support vocabulary workflows, but must not show sentence practice affordances or create sentence review records.

Asset URLs must continue to use centralized media URL helpers or a dedicated PDF document URL helper. PDF.js should receive either authenticated request headers or a short-lived signed document URL; neither path may expose local filesystem details.

The reader should avoid loading or extracting text for the whole document before first render. It should virtualize/lazily render visible pages and persist progress based on the visible/current page.

### PDF.js Transport And Assets

Default web loading should use `pdfjsLib.getDocument({ url, httpHeaders })` with the active account access token and an opaque `document` asset URL. If a runtime cannot reliably send headers, such as a packaged desktop cross-origin path, use a short-lived signed document URL generated by the backend. Do not put durable tokens or filesystem paths in document URLs.

Document asset responses must support `HEAD` and `GET` with byte ranges:

- `Content-Type: application/pdf`
- `Accept-Ranges: bytes`
- `Content-Length`
- `Content-Range` for `206`
- `ETag` and/or `Last-Modified`
- `416` for invalid ranges
- no response compression for PDF bytes

CORS for PDF assets must allow `Authorization` and `Range`, and expose `Accept-Ranges`, `Content-Length`, `Content-Range`, `ETag`, and `Last-Modified` for PDF.js. Private user assets must use private cache headers and must not become shared-cacheable.

PDF.js worker, CMap, standard font, and any WASM assets must be version-aligned with `pdfjs-dist`, packaged by Vite, and verified in desktop packaged runtime. CSP must allow the configured worker source.

### Reader Interaction Model

Text selection is the primary lookup interaction for text PDFs. Single-word click/tap lookup may be supported as a secondary shortcut, but it must not fire while the user is dragging/selecting text and must not block native text selection.

Minimum web v1 controls:

- Current page and total page count.
- Previous/next and jump-to-page.
- Zoom in/out plus reset or fit-width.
- Resume to last page.
- Loading, retry, and controlled error states.
- Manual OCR action when the current page has no usable text layer or the user requests OCR.

Search/find-in-document is not required for v1. If added later, it should use PDF.js text content and remain independent from backend OCR or Sentence Study.

### Large Files And Unsupported PDFs

Large PDFs must use lazy page rendering, render cancellation, bounded canvas/page cache, and device-pixel-ratio caps. Progress should be debounced from visible-page observation, not scroll percentage alone.

V1 must show controlled user states for encrypted/password PDFs, damaged PDFs, unsupported PDFs, extremely large files, failed Range streaming, OCR disabled, OCR unavailable, and OCR no-text results.

`content_profile` is descriptive only for PDFs. Capability flags and `source_type="pdf"` are the authority for disabling Sentence Study and prose-specific behavior.

### TextLayer And Highlight Rules

Study-word highlights and lookup should be driven only from PDF.js text content/textLayer geometry in the primary path. Estimated backend geometry must not drive direct lookup/highlight. Normalize matching conservatively across case, punctuation, whitespace, line breaks, and common ligatures. Hyphenation and phrase matching are best-effort unless reliable page text ordering is available.

Highlight geometry must be transformed through PDF.js viewport state, including zoom, rotation, crop boxes, and page scale. Highlight overlays must be non-blocking so selection remains native-like.

Image-only pages have no direct PDF text lookup/highlight. They can expose manual OCR results through a separate OCR overlay/chooser.

## Mobile Client

Mobile can follow after the web/backend path is stable. Mobile may use a native PDF rendering library or a DOM/PDF.js bridge, but should preserve the same product contract: Reading shelf placement, page progress, no Sentence Study, and manual current-page OCR for scanned pages.

Recommended mobile scope:

- Reuse the page-progress content contract.
- Preserve page layout with zoom and page progress.
- Support text-layer lookup when geometry is available.
- Support manual OCR for current page later if the OCR UI is already stable on web.

## Risks

- PDF.js textLayer quality varies by file and can produce surprising selection order for complex layouts.
- Text-layer highlights must stay aligned across zoom, rotation, and virtualization without blocking native selection.
- Large PDFs can make rendering expensive; the client needs lazy rendering/virtualization and the backend document asset needs Range support.
- PDF.js worker/CMap/standard-font asset configuration can break if library and worker versions drift.
- OCR must avoid exposing local filesystem paths or provider-private page internals.
- Sharing too much Comic code directly can leak comic-specific assumptions into PDF behavior.
- Falling back to backend PNG pages as a default path would reintroduce blurry zoom, inaccessible text, and a custom interaction model.

## Recommended Phases

These are engineering milestones, not public release slices. Public web v1 requires milestones 1 through 4.

1. Backend PDF source type, catalog, units, bundle metadata, access-controlled document asset serving with Range support, fallback page render guardrails, and page progress.
2. Web PDF.js reader with original layout, lazy rendering, zoom, selection, navigation, and progress.
3. PDF.js textLayer lookup, non-blocking study word highlights, and Mark as known.
4. Manual current-page OCR for image/scanned PDFs using backend-rendered OCR input and PDF.js-aligned overlay results.
5. Mobile PDF reader parity.
