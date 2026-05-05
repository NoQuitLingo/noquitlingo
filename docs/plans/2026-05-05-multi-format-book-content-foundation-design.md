# Multi-Format Book Content Foundation Design

Date: 2026-05-05

## Goal

Define the backend content capability foundation for additional book-like formats before committing to Web or Mobile renderer details. The design covers local image-page comics, image-heavy EPUBs, PDF, and MOBI/AZW-family imports while keeping readers protocol-driven.

The immediate goal is not to build a full comic reader or a native MOBI/PDF engine. The immediate goal is to make LumoraLingo able to describe, index, authorize, cache, and deliver non-prose content through stable backend-owned contracts.

## Context

This design supplements `docs/plans/2026-04-30-pre-public-content-processing-architecture.md`. That earlier foundation already introduced spine-first EPUB parsing, lazy EPUB asset serving, content profiles, page progress concepts, and typed locator preparation.

Recent codebase research shows these useful current assets:

- `app/services/content_providers/base.py` defines the provider boundary.
- `app/services/content/content_service.py` registers content providers.
- `app/api/routers/content_interfaces/content_catalog.py` owns catalog and unit endpoints.
- `app/api/routers/content_interfaces/content_bundle.py` owns bundle and asset endpoints.
- `app/services/content_providers/epub_provider.py` plus `app/services/content_providers/epub/*` already separate much of the EPUB package and asset logic.
- `packages/shared/src/hooks/useReadingTracker.ts` already supports sentence and page anchors.
- `apps/web/src/components/reading/PageReadingRenderer.tsx` and `apps/mobile/src/features/reading/native/NativePageReadingRenderer.tsx` can already consume image-page EPUB bundles.

External project research points to these patterns:

- `komga`, `booklore`, and `lanraragi`: server-owned page manifests and lazy page bytes.
- `mihon`, `aniyomi`, `komikku`, `Aidoku`, and `Kotatsu`: archive entry page loaders and manga reader modes.
- `Talebook` and `calibre`: MOBI/AZW conversion-first instead of native reader-first.
- `my-nas`: useful source/file/cache dispatch ideas, but avoid whole-file WebView injection and full archive extraction as the primary path.

## Non-Goals

- Do not implement dedicated Web or Mobile comic reader controls in this design.
- Do not implement OCR UI, translation overlays, or speech balloon editing in this design.
- Do not implement online comic source adapters in the first foundation pass.
- Do not make MOBI/AZW a native first-class reading pipeline.
- Do not make CBR/RAR/7z mandatory for the first comic milestone.
- Do not expose raw archive entry paths, local filesystem paths, or conversion work directories to clients.

## Core Design Decision

Use a backend protocol-first foundation.

Backends own file admission, artifact resolution, archive safety, conversion, page manifests, access checks, and resource delivery. Web and Mobile readers consume bundles, capabilities, page references, and asset URLs. Rendering can later vary by protocol or platform without changing how providers model content.

The first concrete provider should be local `comic` with ZIP/CBZ support. MOBI/AZW should enter as importable artifacts that produce derived EPUBs. PDF should get a provider and manifest strategy, but raster/text-layer delivery can be staged after the protocol is stable.

## Terminology

### ContentArtifact

An artifact is a physical file or derived file known to the content system.

Examples:

- Original EPUB file.
- Original CBZ archive.
- Original PDF file.
- Original MOBI/AZW/AZW3 file.
- Derived EPUB generated from MOBI/AZW conversion.
- Derived page image generated from PDF rasterization.

Target fields:

```python
class ContentArtifact(BaseModel):
    artifact_id: str
    source_type: str
    content_id: str
    role: Literal["original", "derived", "cache"]
    format: str
    container_type: str | None = None
    storage_kind: Literal["local_builtin", "downloaded", "cache", "generated"]
    storage_ref: str
    checksum: str | None = None
    size_bytes: int | None = None
    modified_at: datetime | None = None
    derived_from_artifact_id: str | None = None
    metadata: dict[str, Any] = {}
```

The initial implementation may compute this internally instead of persisting every row, but the contract should be explicit before new providers grow.

### ContentUnit

A content unit is what the user opens and progresses through.

Examples:

- EPUB spine chapter.
- Comic chapter archive.
- PDF document or PDF chapter if outlines are later promoted.
- Converted EPUB unit derived from a MOBI artifact.

Target fields:

```python
class ContentUnitRef(BaseModel):
    unit_id: str
    source_id: str
    source_type: str
    content_id: str
    title: str
    index: int
    content_profile: Literal["prose", "image_pages", "fixed_layout", "mixed"]
    progress_unit: Literal["sentence", "page", "region"]
    artifact_id: str
    total_units: int
    capabilities: ContentCapabilities
```

### PageRef

`PageRef` is the provider-normalized page model for image-page content.

```python
class PageRef(BaseModel):
    page_id: str
    index: int
    title: str | None = None
    source_id: str
    artifact_id: str
    kind: Literal["archive_entry", "epub_asset", "pdf_page", "generated_image", "remote_image"]
    locator: str
    media_type: str | None = None
    width: int | None = None
    height: int | None = None
    checksum: str | None = None
    byte_size: int | None = None
    roles: list[str] = []
    asset_path: str
```

Rules:

- `index` is 0-based and dense within the unit.
- `asset_path` is an opaque provider path for `/api/content/asset`; clients must not parse it.
- `locator` is provider-internal. It may be an archive entry name, a PDF page ordinal, or an EPUB manifest href, but it is never trusted directly from client input.
- `width` and `height` are optional at first, but providers should fill them when cheap because readers can avoid layout jumps.

## Source Types

### Existing

- `epub`: direct EPUB files and derived EPUBs from conversions.
- `audiobook`: audio-first book content.
- `podcast`: feed/episode content.
- `rss`, `plain_text`: text article content.

### New or Expanded

- `comic`: page/image archive content such as CBZ/ZIP first, later CBR/RAR/7z/TAR/directories.
- `pdf`: PDF documents represented by page manifests and optional text/raster resources.

MOBI/AZW/AZW3 should not be user-facing source types in the first design. They are import formats that create a derived EPUB artifact when conversion succeeds. If conversion fails, they remain library artifacts with an actionable status, not readable units.

## Backend API Contract

Keep the existing API shape and make it truly provider-backed for new source types:

- `GET /api/content/catalog/{source_type}` lists content items.
- `GET /api/content/units/{source_type}/{item_id}` lists openable units.
- `GET /api/content/units/{source_type}/{item_id}/with-status` adds progress and mode eligibility.
- `GET /api/content/bundle?source_id=...` returns a `ContentBundle` compatibility payload.
- `GET /api/content/asset?source_id=...&path=...` returns provider-owned bytes.

For page-like content, the bundle should expose page data in two layers:

1. Compatibility layer: `blocks` contains image blocks so current page renderers can work.
2. Protocol layer: `metadata.page_refs` contains normalized `PageRef` objects for future dedicated readers.

Do not add public archive-specific endpoints until the generic contract proves insufficient. A future `page-info` endpoint can be added if readers need a lighter manifest than a full bundle.

## Provider Boundaries

### ComicProvider

Candidate package:

- `app/services/content_providers/comic/`

Responsibilities:

- Resolve accessible comic artifacts.
- Detect logical comic archives separately from physical containers.
- Support ZIP/CBZ first.
- Build page manifests from archive entries without full extraction.
- Extract ComicInfo.xml metadata after page serving is stable.
- Serve individual page bytes lazily.
- Filter junk entries and reject unsafe paths.
- Return `ContentBundle` with `content_profile=image_pages` and `progress_unit=page`.

Initial files can mirror the EPUB split:

- `library_repository.py`: roots, access, item discovery.
- `archive_reader.py`: safe archive listing and entry reads.
- `manifest_builder.py`: page ordering, metadata, page refs.
- `asset_service.py`: lazy page byte serving and media types.
- `provider.py`: compatibility facade implementing `BaseContentProvider`.

### PdfProvider

Candidate package:

- `app/services/content_providers/pdf/`

Responsibilities:

- Resolve accessible PDF artifacts.
- Extract metadata and page count.
- Build page refs with `kind=pdf_page`.
- Define asset delivery strategy without forcing one renderer.

Staged delivery options:

- Phase A: manifest and metadata only, reader not yet exposed.
- Phase B: server-side rasterization to generated page images.
- Phase C: text layer extraction for lookup/search/OCR-like learning features.

The design should not require browser PDF.js as the primary learning path because Web, Desktop, and Mobile need consistent access control and future text/overlay hooks.

### EbookConversionService

Candidate package:

- `app/services/content/conversion/`

Responsibilities:

- Accept MOBI/AZW/AZW3 original artifacts.
- Run a controlled conversion job, preferably through Calibre/ebook-convert or an isolated worker.
- Store conversion status, output path, checksum, stderr excerpt, and converter version.
- Register or expose the derived EPUB artifact through the normal EPUB provider path.

Rules:

- Do not build a native MOBI reader first.
- Do not run shell conversion with unchecked paths or inherited environment surprises.
- Preserve the original artifact for provenance and export.
- Conversion failure should be visible to the library UI as a recoverable status.

## Format Handling Rules

### Comic ZIP/CBZ MVP

Support first:

- `.cbz`
- `.zip`

Required behavior:

- Verify physical container type, not extension only.
- Enumerate entries without full extraction.
- Keep only supported image media types.
- Filter `__MACOSX`, AppleDouble `._*`, dotfiles, directory entries, hidden/system files, and obvious non-page files.
- Reject path traversal and absolute paths.
- Sort with numeric-aware natural ordering.
- Assign dense 0-based page indexes.
- Serve page bytes lazily by opaque page asset path.

Deferred:

- RAR/CBR.
- 7z/CB7.
- TAR/CBT.
- Password-protected archives.
- Multi-volume archives.
- Full ComicInfo.xml write-back.

### Image-Heavy EPUB

Image-heavy EPUB remains under the EPUB provider, not the comic provider.

Rules:

- Use spine-first EPUB parsing.
- Classify units as `image_pages` or `fixed_layout` through existing profile logic.
- Represent page images as `PageRef` when useful, but preserve current image blocks for compatibility.
- Do not infer prose support just because XHTML exists.

### PDF

PDF is not an archive and should not be forced through the EPUB image block model internally.

Rules:

- A PDF provider owns page count, page references, and text/raster extraction strategy.
- Page rendering assets should be generated or streamed through provider-owned asset paths.
- Text extraction, if present, is an analysis layer that can later feed lookup and review.

### MOBI/AZW/AZW3

MOBI/AZW-family files enter as originals, then convert to EPUB.

Rules:

- Converted EPUBs reuse the EPUB provider.
- The original file remains attached to the item.
- Conversion status belongs in artifact or source item metadata.
- A failed conversion should not create a broken readable unit.

## Access Control

Every provider must resolve artifacts through a user-aware access resolver before listing units or serving bytes.

Rules:

- Built-in local content remains accessible through built-in source rules.
- Downloaded remote content requires a completed `download_records` row or equivalent source-subscription grant.
- Asset/page routes must enforce the same access boundary as catalog and bundle routes.
- Clients only pass `source_id` and opaque `asset_path` values that came from a previous authorized response.
- Providers must not accept absolute filesystem paths or raw archive entry names from clients as authoritative locators.

## Progress Model

Use one authority per content family.

For Phase 1 comic/page-like support, use the existing anchor-based progress semantics because Web and Mobile already support page anchors:

```ts
type ContentAnchor =
  | { kind: "sentence"; index: number }
  | { kind: "page"; index: number };
```

Rules:

- Prose units use sentence anchors.
- Comic/image/PDF units use page anchors.
- `page` anchors use provider-normalized dense 0-based indexes.
- Do not introduce a third progress authority for comics.
- If region progress becomes necessary, extend the anchor/locator model explicitly and migrate callers deliberately.
- Do not reuse podcast or audiobook playback progress tables for page reading.

## Cache Model

Separate caches by responsibility:

- Manifest cache: artifact fingerprint to page/unit metadata.
- Page byte cache: page original bytes or generated raster outputs.
- Derived artifact cache: converted EPUBs or rasterized PDF pages.
- Reader runtime cache: Web/Mobile prefetch and image cache.
- Analysis cache: future OCR/page object results.

Cache keys should include:

- artifact checksum when available.
- fallback physical fingerprint such as normalized path plus size plus modified time.
- page locator or page id.
- transform parameters, such as raster DPI or image processing options.
- analyzer/converter version for derived outputs.

Avoid runtime hash values that are not stable across processes or versions.

## Rendering Contract

Rendering is intentionally out of scope for this foundation pass, but the protocol must make renderers possible.

Readers should be able to decide from bundle metadata:

- `metadata.content_profile`
- `metadata.progress_unit`
- `metadata.capabilities`
- `metadata.page_refs`
- image blocks in `blocks`

Current Web and Mobile can initially reuse their page renderers for image blocks. Future renderers may add:

- paged mode.
- webtoon/continuous mode.
- RTL/LTR direction.
- spread/double-page layout.
- fit width, fit height, contain, actual size.
- zoom and pan.
- thumbnail strip.
- OCR/page object overlays.

Those UI features should consume the same `PageRef` and asset contract rather than archive-specific APIs.

## Suggested Implementation Phases

### Phase 0: Contract Tightening

- Add or document `PageRef` and artifact metadata shapes.
- Extend shared schemas carefully without breaking current EPUB consumers.
- Ensure content type names distinguish source type from import artifact format.

### Phase 1: ZIP/CBZ Comic Foundation

- Add `comic` source type.
- Implement `ComicProvider` for ZIP/CBZ.
- Build page manifests lazily.
- Serve page assets through `/api/content/asset`.
- Return bundles with image blocks and `metadata.page_refs`.
- Add page progress validation.

### Phase 2: Library and Download Integration

- Add comic entries to source subscriptions and local library roots.
- Ensure downloaded comics use the same access checks as EPUB downloads.
- Add catalog and shelf status fields for page count and reading progress.

### Phase 3: MOBI/AZW Conversion Fallback

- Treat MOBI/AZW/AZW3 as importable originals.
- Add conversion job model/service.
- Feed successful outputs into EPUB provider.
- Surface conversion failures as item status.

### Phase 4: PDF Manifest Foundation

- Add `pdf` source type.
- Extract metadata and page count.
- Define page refs and progress.
- Defer raster/text delivery until a concrete renderer path is chosen.

### Phase 5: Rich Page Analysis

- Add page hash and page analysis storage.
- Store OCR objects with bbox, reading order, text, translation, and confidence.
- Feed object text into lookup/TTS/review only after the analysis model is stable.

## Testing Strategy

Backend tests should lead.

Required early tests:

- source id parsing for new source types.
- ZIP/CBZ physical type detection.
- archive entry filtering and natural sorting.
- path traversal rejection.
- authorized asset serving and unauthorized rejection.
- page manifest cache invalidation by fingerprint.
- bundle compatibility shape for page-like content.
- page progress validation for `anchor_kind=page`.
- conversion command builder path safety.

Web/Mobile tests can wait until renderer work starts, except for shared type/API compatibility checks once schemas change.

## Risks

### Progress Authority Split

Multiple progress tables can disagree.

Mitigation: designate anchor-based `ContentProgress` semantics for page content in the implementation plan unless an explicit migration says otherwise.

### Access Regression

Page asset endpoints can bypass source subscriptions or download checks.

Mitigation: centralize artifact resolution and test every asset route with allowed and denied users.

### Overbuilding A Library Server

The product can drift toward a mini-Calibre/Komga.

Mitigation: only build what supports learning anchors, page delivery, conversion fallback, and future OCR overlays.

### Large Image Memory Pressure

Clients can run out of memory if the backend encourages eager extraction or giant image delivery.

Mitigation: lazy page serving first, dimensions when cheap, optional generated/downsampled assets later.

### Format Entrance Drift

Import filters, source types, providers, schemas, and readers can disagree.

Mitigation: add a single format capability registry or checklist before exposing any new format in UI.

## Open Decisions

1. Should `PageRef` be promoted to a typed top-level `ContentBundle.pages` field immediately, or stay under `metadata.page_refs` until readers are updated?
2. Should `comic` catalog represent a series with chapter units, or each archive as a single item in the MVP?
3. Which library should handle PDF page count and future rasterization on the backend?
4. Should conversion jobs run in the main backend process, a managed sidecar, or an external worker?
5. Should page dimensions be computed during manifest build or lazily after first asset access?

## Bottom Line

The safest next foundation is backend-owned `ContentArtifact`, `ContentUnit`, and `PageRef` semantics with a ZIP/CBZ `ComicProvider` MVP. This extends the existing content protocol without forcing a renderer decision, keeps MOBI/AZW conversion-first, and leaves PDF/OCR as staged protocol-compatible additions.
