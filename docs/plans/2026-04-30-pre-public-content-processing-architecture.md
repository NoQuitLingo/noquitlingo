# Pre-Public Content Processing Architecture Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Use the pre-public window to stabilize LumoraLingo's EPUB, future MOBI/AZW, comic, OCR, and learning-overlay content architecture before public contracts become expensive to change.

**Architecture:** Keep backend-owned parsing, manifests, resources, access control, and learning anchors. Keep Web/Mobile readers responsible for rendering and interaction. Evolve the current sentence-centric EPUB pipeline into a normalized content model that still supports prose learning while making room for page/image/OCR content.

**Tech Stack:** FastAPI, Pydantic, SQLAlchemy, stdlib ZIP/OPF/spine parsing plus BeautifulSoup, React/Vite, React Native/Expo, shared TypeScript API/hooks, existing content subscription/download infrastructure.

---

## Status

- Draft plan produced from current codebase research plus external ebook/comic research.
- Implemented on 2026-04-30 across Milestones 0-6: spine-first EPUB package parsing, manifest-backed lazy asset reads, content profiles, optional stable block/sentence anchors, and typed progress locators.
- Existing public endpoints remain additive/backward-compatible; source ids still use `epub:{book_id}:{chapter_index}` in this foundation pass.
- Detailed implementation plan: `docs/plans/2026-04-30-pre-public-content-processing-implementation.md`.

## Implemented Foundation Contract

- EPUB catalog/units now derive reading order from the OPF spine instead of loose archive item order.
- EPUB assets resolve through normalized manifest hrefs and are read lazily from the EPUB container when requested.
- EPUB bundle metadata includes `content_profile`, `progress_unit`, and capability flags so prose, image-heavy, mixed, and fixed-layout content can be routed differently without changing existing endpoints.
- Sentence Study remains sentence-only: unsupported EPUB units stay visible for Reading but are hidden/rejected for Sentence Study entry points.
- Content blocks and flattened sentences may include stable `block_id`, `anchor_id`, and per-block sentence coordinates while preserving legacy global sentence indexes.
- `content_progress_cursors.locator` stores typed progress coordinates for new writes while preserving legacy progress fields for compatibility.

## Context Gathered

### Current LumoraLingo Backend

Primary files:

- `app/services/content_providers/epub_provider.py`
- `app/services/content_providers/base.py`
- `app/services/content/content_service.py`
- `app/api/routers/content_interfaces/content_catalog.py`
- `app/api/routers/content_interfaces/content_bundle.py`
- `app/api/routers/content_interfaces/reading.py`
- `app/services/content/content_catalog_service.py`
- `app/services/content/content_bundle_overlay_service.py`
- `app/services/content/source_subscription_service.py`
- `app/services/content/source_subscription_downloads.py`
- `app/services/content/source_subscription_refresh.py`
- `app/services/core/source_id.py`
- `app/models/content/content_schemas.py`
- `app/models/learning/learning_orm.py`
- `app/services/learning/progress_cursor_service.py`

Relevant tests:

- `tests/test_epub_provider_helpers.py`
- `tests/test_epub_blocks.py`
- `tests/test_epub_listing.py`
- `tests/test_content_catalog_router_unit.py`
- `tests/test_content_bundle_router_unit.py`
- `tests/test_reading_router_unit.py`
- `tests/test_content_source_subscription_models_unit.py`

### Current LumoraLingo Web/Mobile Readers

Primary Web files:

- `apps/web/src/components/reading/ReadingMode.tsx`
- `apps/web/src/components/reading/ReaderView.tsx`
- `apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx`
- `apps/web/src/components/reading/readingNodes.ts`
- `apps/web/src/components/content/shared/SentenceBlock.tsx`
- `apps/web/src/components/reading/MemoizedImage.tsx`
- `apps/web/src/components/reading/WordInspector.tsx`
- `apps/web/src/components/reading/clickDelegation.ts`
- `apps/web/src/utils/ReadingTracker.ts`
- `apps/web/src/utils/mediaUrl.ts`

Primary Mobile/shared files:

- `apps/mobile/src/components/UnifiedArticleListMobile.tsx`
- `apps/mobile/app/reading/[id].tsx`
- `apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx`
- `apps/mobile/src/features/reading/native/normalizeArticleNodes.ts`
- `apps/mobile/src/features/reading/native/sentenceAnchors.ts`
- `apps/mobile/src/features/reading/native/NativeSentence.tsx`
- `apps/mobile/src/features/reading/native/renderSentenceTokens.tsx`
- `apps/mobile/src/features/reading/native/NativeImageBlock.tsx`
- `apps/mobile/src/features/reading/readingAssetUrl.ts`
- `packages/api/src/endpoints/reading.ts`
- `packages/api/src/endpoints/sentence-study.ts`
- `packages/shared/src/hooks/useArticleReader.ts`
- `packages/shared/src/hooks/useReadingTracker.ts`
- `packages/shared/src/hooks/useCollocationLoader.ts`
- `packages/shared/src/hooks/useWordExplainer.ts`

### External Research Inputs

- `C:\workspace\books-reading\EPUB_MOBI_PROCESSING_PIPELINES.md`
- `C:\workspace\books-reading\COMIC_PROCESSING_TECHNICAL_RESEARCH.md`
- `C:\workspace\books-reading\OPEN_SOURCE_LICENSE_CONSTRAINTS.md`

Key references to borrow from:

- `komga`: server-native EPUB/container graph, manifest/spine/nav/page-list/fixed-layout analysis.
- `booklore`: backend/frontend split, EPUB resource streaming, CBX page APIs.
- `calibre`: separation of import, metadata, conversion, normalized representation, and viewing.
- `Talebook`: pragmatic `mobi/azw/azw3 -> epub` conversion fallback.
- `Audiobookshelf`: format-aware progress coordinates and per-format reader dispatch tradeoffs.
- `mangayomi`: native parsing boundary feeding app-owned rendering.
- `mihon` / `aniyomi` / `komikku`: EPUB-as-image-container and page loader patterns.
- `Aidoku` / `Kotatsu`: lazy archive/page loading and comic reader UX.
- `Tachidesk-Sorayomi` / `MangaReader`: online source adapter vocabulary, but with backend-owned execution preferred.
- `seeneva-reader-android`: object-level OCR, speech balloon/page object detection, and object-level TTS.

License constraint: external projects should be used primarily for architecture and behavior-level learning. Direct code copying is only acceptable after license review, with MIT/BSD/Apache sources preferred and GPL/AGPL/MPL sources treated as clean-room references unless legal review says otherwise. See `C:\workspace\books-reading\OPEN_SOURCE_LICENSE_CONSTRAINTS.md`.

---

## Why Pre-Public Status Changes The Plan

If the product were already widely public, the safest path would be conservative compatibility: patch `EpubProvider`, preserve every implicit source id/progress behavior, and avoid large schema shifts.

Because LumoraLingo is not fully public, the better path is to fix foundations now:

- Define stable content terminology before new APIs spread.
- Split EPUB parsing from catalog, asset serving, progress, and rendering concerns.
- Replace item-order EPUB parsing with spine-first package analysis.
- Add page/image/OCR concepts before comic features force awkward retrofits.
- Clarify progress semantics before more content types reuse audio-oriented fields like `position_seconds`.
- Keep necessary compatibility for existing local data and tests, but avoid over-preserving accidental internals.

The most important change in priority is this:

```text
Before public release:
  prefer structural cleanup and clear contracts

After public release:
  prefer additive compatibility and migrations
```

---

## Current Contract Snapshot

### Backend API Surface

Existing EPUB flows are centered around these endpoints:

- `GET /api/content/catalog/epub`
- `GET /api/content/units/epub/{item_id}`
- `GET /api/content/units/epub/{item_id}/with-status`
- `GET /api/content/bundle?source_id=epub:{item_id}:{chapter_index}`
- `GET /api/content/asset?source_id=...&path=...`
- `POST /api/reading/start`
- `PUT /api/reading/heartbeat`
- `POST /api/reading/end`
- `POST /api/reading/word-click`

The main response carrier is `ContentBundle`:

- `id`
- `source_type`
- `title`
- `full_text`
- `metadata`
- `blocks`
- `sentences`
- `sentence_count`
- `study_highlights`
- `unclear_sentences`

The main block types are:

- `paragraph`
- `image`
- `heading`
- `subtitle`
- `audio_segment`

### Frontend Contract

Web and Mobile both assume:

- A chapter is addressable by `source_id = epub:{book_id}:{chapter_index}`.
- Paragraph blocks have `sentences[]`.
- Global sentence indexes drive resume, progress, lookup, collocations, and review signals.
- Images are inline blocks, not primary reading units.
- Asset URLs are built through backend-origin helpers and token fallback.

### Access Contract

EPUB access currently depends on:

- Built-in local EPUBs: filenames prefixed with `local/` are allowed.
- Downloaded EPUBs: user must have a completed `download_records` row.
- Native downloaded EPUB path: `<CONTENT_DOWNLOAD_DIR>/epub/{item_id}`.
- Asset endpoint must enforce the same EPUB access boundary.

This access model should be preserved.

---

## Current Architecture Problems

### 1. `EpubProvider` Has Too Many Responsibilities

`EpubProvider` currently handles:

- filesystem discovery
- stable id hashing
- filename/id resolution
- EPUB reading
- metadata/cover detection
- article extraction
- image extraction
- block extraction
- sentence splitting
- bundle construction
- in-memory cache policy
- asset byte serving

This makes it hard to change EPUB parsing without also risking catalog, bundle, image, and progress behavior.

### 2. The Original EPUB Parsing Was Not Spine-First

Before this design was implemented, `_extract_articles()` iterated the reader library's item list and filtered document-like items. That was weaker than using EPUB package/spine order.

Risks:

- Chapter order can be wrong.
- Nav/TOC/metadata documents can leak into candidates.
- Fixed-layout/image-heavy EPUBs can be misclassified.
- Source ids based on filtered indexes can drift when parsing changes.

### 3. Text Filters Hide Image-Only Content

Current logic skips documents with flattened text length under 100, and the units path filters chapters with fewer than 3 paragraph sentences.

This is reasonable for prose sentence study, but wrong for:

- image-only EPUBs
- fixed-layout books
- illustrated books
- manga/comic EPUBs
- pages intended for OCR

### 4. Asset Serving Is Eager And Path Resolution Is Weak

`_extract_images()` eagerly stores all image bytes in memory. `get_image()` resolves by exact path or basename fallback.

Risks:

- Large EPUBs can consume too much memory.
- Duplicate image basenames can serve the wrong image.
- Relative paths are not resolved against the XHTML document base path.
- MIME type comes from filename rather than manifest media type when available.

### 5. Progress Semantics Are Overloaded

For EPUB, `ContentProgressCursor.position_seconds` actually stores sentence progress count.

This is workable today but weak for:

- page-based comics
- fixed-layout EPUB
- OCR regions
- EPUB CFI or DOM/spine anchors
- future cross-device native reader positions

### 6. Source IDs Are Useful But Too Fragile

Current source ids are string-shaped: `epub:{item_id}:{unit_index}`.

Risks:

- Colon-containing ids are unsafe.
- Some code paths use stable hash ids while older/status paths can use filenames.
- Chapter indexes may change if parser filtering changes.
- Existing progress/review/lookup records depend on source ids being stable.

### 7. Frontend And Mobile Are Strongly Sentence-Centric

Current Web/Mobile readers use sentence indexes for:

- virtual scrolling and resume
- reading tracker heartbeat
- lookup sidebar item identity
- collocation loading
- review signals
- sentence inspector
- source-scoped vocabulary logs

This should remain for prose, but cannot be the only anchor model for page/image/OCR content.

---

## Target Terminology

Use these terms consistently in future code and docs.

### ContentSource

Origin of content.

Examples:

- built-in local EPUB folder
- remote reading subscription source
- podcast feed
- future online comic source

### ContentItem

Logical user-facing item.

Examples:

- a book
- a comic series
- a podcast episode
- an audiobook

### ContentFormat

Physical or imported format.

Examples:

- `epub`
- `mobi`
- `azw3`
- `cbz`
- `zip`
- `pdf`

### ContentUnit

Readable/studiable unit inside an item.

Examples:

- EPUB spine chapter
- comic chapter
- audiobook track
- podcast episode segment

### OriginalArtifact

The original uploaded/imported/downloaded file, preserved unchanged.

Examples:

- original EPUB
- original MOBI
- original CBZ

### DerivedArtifact

Generated data or transformed format.

Examples:

- converted EPUB from MOBI
- normalized manifest JSON
- extracted thumbnail
- OCR results
- translation layer

### NormalizedManifest

Backend-generated structure that describes a content item/unit in product-native terms.

For EPUB, this includes:

- metadata
- manifest resources
- spine order
- nav/toc
- cover resource
- unit list
- capabilities

For comics, this includes:

- chapters
- page refs
- page dimensions
- page order
- resource/cache keys

### ResourceRef

Reference to a binary or text resource inside an artifact.

Examples:

- EPUB image/CSS/font resource
- CBZ archive image entry
- generated thumbnail

### TextBlock

Normalized prose block that may contain sentence-bearing text.

### PageRef

Visual page reference for image/fixed-layout/comic content.

Fields should eventually include:

- `page_id`
- `page_index`
- `kind`
- `resource_ref`
- `width`
- `height`
- `reading_order`
- `cache_key`

### PageObject

Detected object on a page.

Examples:

- speech balloon
- caption
- sound effect
- panel
- unknown OCR region

### PageAnalysis

Derived analysis for one page.

Fields should eventually include:

- `page_id`
- `image_hash`
- `analyzer_version`
- `objects[]`

### ContentAnchor

Stable anchor for progress, lookup, highlights, review, and OCR provenance.

Possible fields:

- `anchor_id`
- `source_id`
- `unit_id`
- `block_id`
- `sentence_index`
- `page_index`
- `region_id`
- `char_start`
- `char_end`

---

## Target Architecture

### Principle 1: Preserve Originals, Generate Manifests

Original files should remain authoritative for storage and provenance. Readers and learning systems should consume normalized manifests and derived artifacts.

```text
OriginalArtifact
  -> parser/converter/analyzer
  -> NormalizedManifest
  -> ResourceRefs / TextBlocks / PageRefs / PageAnalysis
  -> reader + learning overlays
```

### Principle 2: Backend Owns Parsing And Resource Delivery

This matches existing LumoraLingo strengths:

- access control is server-side
- download records are server-side
- content asset URLs are backend-origin aware
- vocabulary/progress/review provenance is server-side

Frontend readers should not need to understand EPUB ZIP structure, MOBI internals, online comic scraping, or archive path safety.

### Principle 3: Prose And Page/Image Pipelines Share Library Concepts, Not Low-Level Models

Prose EPUB and comic/image content can share:

- content source
- content item
- content unit
- access control
- artifact storage
- progress records
- lookup/review/highlight concepts

They should not be forced through the same low-level sentence block model.

### Principle 4: Learning Features Need Stable Anchors

Sentence index can remain the prose anchor, but it should become one projection of a broader anchor model.

For page/OCR content, learning features need anchors like:

- page index
- region id
- bounding box
- OCR text span
- reading order

### Principle 5: OCR Is Object-Level, Not Page-Text-Blob First

Borrow the `seeneva-reader-android` direction:

```text
Page image
  -> detect objects/regions
  -> crop region
  -> OCR region
  -> normalize text
  -> translate/TTS/lookup by region
```

Whole-page OCR can be a fallback or search aid, not the canonical model.

---

## Target Pipeline Taxonomy

### Prose EPUB Pipeline

```text
EPUB OriginalArtifact
  -> container.xml / OPF parse
  -> manifest graph
  -> spine order
  -> nav/toc/page-list/landmarks
  -> per-spine document normalization
  -> TextBlocks + sentence anchors
  -> ContentBundle compatibility payload
  -> Web/Mobile prose reader
```

Borrow from:

- `komga` for EPUB graph/structure.
- `booklore` for backend resource streaming.
- `calibre` for stage separation.

### MOBI/AZW Import Pipeline

```text
MOBI/AZW OriginalArtifact
  -> metadata extraction when cheap
  -> conversion job via Calibre/ebook-convert
  -> EPUB DerivedArtifact
  -> Prose EPUB pipeline
```

Borrow from:

- `Talebook` for pragmatic conversion-first reading.
- `calibre` for conversion maturity.

Avoid implementing a native MOBI reader as the first path.

### Local Comic/CBX Pipeline

```text
CBZ/ZIP/RAR/7Z/TAR/Directory OriginalArtifact
  -> real container detection
  -> metadata extraction: ComicInfo.xml, filename fallback
  -> Series / Chapter / PageRef model
  -> lazy page resource serving
  -> page reader: paged/webtoon/spread
```

Borrow from:

- `booklore` and `komga` for server-side page APIs.
- `Aidoku`, `mihon`, and `Kotatsu` for lazy archive/page loading.

### Image-Heavy EPUB Pipeline

This is distinct from prose EPUB.

```text
EPUB OriginalArtifact
  -> spine-first parse
  -> detect fixed-layout or image-dominant units
  -> extract PageRefs from XHTML/spine images
  -> page-based reader
  -> optional OCR/PageAnalysis
```

Borrow from:

- `mihon` / `aniyomi` / `komikku` for EPUB-as-image-container.
- `komga` for fixed-layout/Divina compatibility flags.

Avoid treating image extraction as proof of normal prose EPUB support.

### Online Comic Source Pipeline

```text
SourceDefinition
  -> backend source adapter execution
  -> SeriesResult / ChapterResult / PageResult
  -> Remote PageRef
  -> proxy/cache/download option
  -> same page reader and OCR pipeline
```

Borrow from:

- `Tachidesk-Sorayomi` for thin clients receiving server-resolved pages.
- `MangaReader` for adapter method vocabulary.
- `lanraragi` for auth/source/download/metadata plugin separation.

Avoid client-side scraper plugins and direct remote image hotlinking as durable architecture.

---

## Proposed Backend Package Split

This is a target internal split, not necessarily a single PR.

### EPUB Library Repository

Owns:

- roots: downloaded and local
- file discovery
- file signatures
- stable physical artifact resolution
- local vs downloaded path boundaries

Candidate file:

- `app/services/content_providers/epub/library_repository.py`

### EPUB Package Reader

Owns:

- opening EPUB safely
- reading `container.xml`
- resolving OPF path
- exposing manifest resources
- resolving package-relative paths

Candidate file:

- `app/services/content_providers/epub/package_reader.py`

### EPUB Manifest Parser

Owns:

- metadata
- manifest
- spine
- nav/toc
- cover reference
- page-list/landmarks if available
- fixed-layout/rendition hints

Candidate file:

- `app/services/content_providers/epub/manifest_parser.py`

### EPUB Unit Builder

Owns:

- spine item to `ContentUnit` conversion
- prose vs image-heavy classification
- unit-level capabilities
- stable unit ids

Candidate file:

- `app/services/content_providers/epub/unit_builder.py`

### EPUB Text Normalizer

Owns:

- structured DOM traversal
- block extraction
- sentence splitting
- lists/blockquotes/figures/captions
- stable block/sentence anchors

Candidate file:

- `app/services/content_providers/epub/text_normalizer.py`

### EPUB Asset Service

Owns:

- lazy asset byte serving
- manifest media types
- relative path resolution
- duplicate basename rejection or disambiguation
- cache headers

Candidate file:

- `app/services/content_providers/epub/asset_service.py`

### Compatibility Facade

Keep current public callers stable initially.

Candidate file:

- `app/services/content_providers/epub_provider.py`

Role:

- Continue exposing current `EpubProvider` methods.
- Delegate internally to the split services.
- Preserve `/api/content/*` response shape while new internals mature.

---

## Data Model Sketch

### Normalized Manifest

Initial Python/Pydantic shape can be internal-only:

```python
class NormalizedManifest(BaseModel):
    artifact_id: str
    source_type: str
    item_id: str
    title: str
    metadata: dict[str, Any]
    resources: list[ResourceRef]
    units: list[ContentUnitRef]
    capabilities: dict[str, Any]
```

### ResourceRef

```python
class ResourceRef(BaseModel):
    resource_id: str
    href: str
    normalized_path: str
    media_type: str | None = None
    role: str | None = None
```

### ContentUnitRef

```python
class ContentUnitRef(BaseModel):
    unit_id: str
    source_id: str
    index: int
    title: str
    spine_href: str | None = None
    profile: Literal["prose", "image_pages", "fixed_layout", "mixed"]
    capabilities: dict[str, Any]
```

### ContentAnchor

```python
class ContentAnchor(BaseModel):
    anchor_id: str
    source_id: str
    unit_id: str | None = None
    block_id: str | None = None
    sentence_index: int | None = None
    page_index: int | None = None
    region_id: str | None = None
    char_start: int | None = None
    char_end: int | None = None
```

### PageRef

```python
class PageRef(BaseModel):
    page_id: str
    unit_id: str
    page_index: int
    resource_ref: str
    width: int | None = None
    height: int | None = None
    reading_order: int | None = None
    cache_key: str
```

### PageAnalysis

```python
class PageAnalysis(BaseModel):
    page_id: str
    image_hash: str
    analyzer_version: str
    objects: list[PageObject]
```

### PageObject

```python
class PageObject(BaseModel):
    object_id: str
    type: Literal["balloon", "caption", "sfx", "panel", "unknown"]
    bbox: dict[str, float]
    reading_order: int
    source_lang: str | None = None
    ocr_text: str | None = None
    normalized_text: str | None = None
    translation_text: str | None = None
    confidence: float | None = None
```

---

## Compatibility Strategy

### Preserve Existing Endpoints First

Keep these endpoints stable while internals change:

- `/api/content/catalog/epub`
- `/api/content/units/epub/{item_id}`
- `/api/content/units/epub/{item_id}/with-status`
- `/api/content/bundle`
- `/api/content/asset`
- `/api/reading/start`
- `/api/reading/heartbeat`
- `/api/reading/end`

### Add Fields Instead Of Replacing Fields

Current Web/Mobile readers should continue receiving:

- `blocks`
- paragraph `sentences[]`
- `sentence_count`
- `metadata.resume_sentence_index`
- current `study_highlights`
- current `unclear_sentences`

New optional fields can be added safely:

- `metadata.content_profile`
- `metadata.progress_unit`
- `metadata.manifest_version`
- `metadata.has_stable_anchors`
- `metadata.has_image_pages`
- `metadata.has_ocr_regions`
- block-level `block_id`
- image-level `image_width`, `image_height`, `page_index`
- sentence-level anchor ids later

### Keep Sentence Stream For Prose Learning

For text-heavy EPUB, sentence-index features stay primary.

For page/OCR content, provide a derived sentence stream only when the text exists and maps back to page/region anchors.

### Stabilize Source IDs Before Changing Them

Short-term:

- Keep `epub:{item_id}:{unit_index}`.
- Ensure all backend paths agree whether `{item_id}` means stable book id or filename.
- Add tests for source id consistency.

Medium-term:

- Add a structured source reference internally.
- Add source-id v2 only if needed.
- Migrate persisted progress/lookup/review records deliberately, not opportunistically.

### Progress Migration

Short-term:

- Keep `position_seconds` as sentence progress for existing EPUB prose records.
- Add explicit `metadata.progress_unit = "sentence"` to bundle metadata.

Medium-term:

- Add a JSON locator to `ContentProgressCursor` or a companion table.
- Store sentence/page/region/spine locators explicitly.

Long-term:

- Frontend prefers locator-based resume when available.
- Fallback remains `resume_sentence_index` for legacy prose chapters.

---

## Reference Patterns Adopted

These are behavior and architecture patterns to reimplement in LumoraLingo's own code. License constraints are tracked separately in `C:\workspace\books-reading\OPEN_SOURCE_LICENSE_CONSTRAINTS.md`; do not copy GPL/AGPL/MPL implementation code into this project without explicit legal review.

### Adopt From `komga`

- EPUB package graph, not item-order scraping.
- Spine-first reading order.
- Nav/toc/page-list/landmarks awareness.
- Fixed-layout/image-page detection.
- Server-side media container mindset.

### Adopt From `booklore`

- Backend metadata/resource serving with frontend reader UX.
- Resource streaming instead of whole-file client ownership.
- Clean page count/page info/page bytes API pattern for CBX/comics.

### Adopt From `calibre`

- Separate import, metadata, conversion, normalized representation, and viewing.
- Preserve originals and generate derived artifacts.
- Do not let format-specific code leak everywhere.

### Adopt From `Talebook`

- Convert difficult ebook formats to EPUB before reading.
- Use Calibre tooling where it is the pragmatic choice.

### Adopt From `mihon` / `aniyomi` / `komikku`

- Image-heavy EPUB can be parsed as spine XHTML -> image pages.
- This is a separate mode from prose EPUB, not a replacement.

### Adopt From `seeneva-reader-android`

- Object-level OCR and object-level TTS.
- Page object detection before OCR.

---

## Patterns Rejected As Defaults

- Full extraction to disk for every EPUB/CBZ before reading.
- Archive entry order as a replacement for EPUB spine order.
- Whole-page OCR text blobs as canonical translation data.
- Client-side scraper plugins for online comic sources.
- Direct remote image hotlinking as a durable reader path.
- Browser-only MOBI parsing as the main learning path.
- One reader component that owns parsing, OCR, progress, and learning state.
- Treating image-only EPUB extraction as normal prose ebook support.

---

## Phased Implementation Plan

This plan is intentionally split into phases. Each phase should preserve currently passing behavior unless the phase explicitly includes a migration.

### Phase 0: Lock Concepts And Guardrails

**Goal:** Make terminology and current contracts explicit before code changes.

**Files:**

- Modify: `docs/plans/2026-04-30-pre-public-content-processing-architecture.md`
- Optional later: `AGENTS.md` if decisions become stable project memory

**Steps:**

1. Review this document with the product direction in mind.
2. Decide whether `ContentItem`, `ContentUnit`, `NormalizedManifest`, `ResourceRef`, `PageRef`, and `ContentAnchor` are acceptable canonical terms.
3. Decide whether prose EPUB and comic/image content should remain separate pipelines that share library/access/progress infrastructure.
4. If approved, update stable memory only with durable architectural decisions, not implementation-progress notes.

**Verification:**

- No code verification required.
- Document review checklist:
  - terms accepted
  - non-goals accepted
  - phased order accepted
  - compatibility boundaries accepted

### Phase 1: Add EPUB Package/Manifest Internals Behind Current Provider

**Goal:** Make EPUB parsing spine-first without changing public endpoint behavior.

**Files:**

- Create: `app/services/content_providers/epub/__init__.py`
- Create: `app/services/content_providers/epub/package_reader.py`
- Create: `app/services/content_providers/epub/manifest_parser.py`
- Create: `app/services/content_providers/epub/types.py`
- Modify: `app/services/content_providers/epub_provider.py`
- Test: `tests/test_epub_provider_helpers.py`
- Test: `tests/test_epub_blocks.py`

**Implementation outline:**

1. Add internal models for package metadata, manifest resources, and spine entries.
2. Parse `META-INF/container.xml` and OPF location explicitly.
3. Extract manifest resources keyed by id and href.
4. Extract spine order from OPF.
5. Reject malformed EPUBs whose package metadata or spine cannot be read safely.
6. Keep `EpubProvider.get_articles()`, `fetch()`, and `get_image()` signatures stable.
7. Make article extraction follow declared manifest resources in spine order.

**Tests to add or update:**

- spine order differs from raw item order
- nav/toc document is not treated as normal chapter unless in spine
- malformed EPUBs fail closed instead of exposing undeclared ZIP entries
- existing provider helper tests still pass

**Verification command:**

```powershell
uv run pytest tests/test_epub_provider_helpers.py tests/test_epub_blocks.py -v
```

### Phase 2: Fix EPUB Resource Resolution And Lazy Asset Serving

**Goal:** Stop relying on eager all-image extraction and basename fallback as the main asset path.

**Files:**

- Create: `app/services/content_providers/epub/asset_service.py`
- Modify: `app/services/content_providers/epub_provider.py`
- Modify: `app/api/routers/content_interfaces/content_bundle.py`
- Test: `tests/test_content_bundle_router_unit.py`
- Test: `tests/test_epub_provider_helpers.py`

**Implementation outline:**

1. Store resource metadata from manifest, including href and media type.
2. Resolve image refs against the current XHTML document base path using POSIX path normalization.
3. Serve assets by validated resource path from the EPUB container on demand.
4. Keep `/api/content/asset?source_id=...&path=...` stable.
5. Keep token fallback behavior unchanged for Web/Mobile/Desktop.
6. Retain basename fallback only as explicit legacy fallback, covered by tests.
7. Add cache headers using mtime/hash where feasible.

**Tests to add or update:**

- nested XHTML references `../Images/foo.jpg` correctly
- duplicate image basenames do not return the wrong asset
- asset path traversal is rejected
- manifest media type wins over filename guessing when available
- existing asset endpoint auth/access behavior remains intact

**Verification command:**

```powershell
uv run pytest tests/test_content_bundle_router_unit.py tests/test_epub_provider_helpers.py -v
```

### Phase 3: Add Unit-Level Content Profiles And Capabilities

**Goal:** Stop assuming every EPUB chapter is prose sentence-study material.

**Files:**

- Modify: `app/models/content/content_schemas.py`
- Modify: `app/services/content_providers/epub_provider.py`
- Modify: `app/api/routers/content_interfaces/content_catalog.py`
- Modify: `app/services/content/content_catalog_service.py`
- Test: `tests/test_content_catalog_router_unit.py`
- Test: `tests/test_epub_listing.py`

**Implementation outline:**

1. Add optional metadata fields for `content_profile` and `progress_unit`.
2. Classify units as `prose`, `image_pages`, `fixed_layout`, or `mixed`.
3. Keep prose units sentence-study capable.
4. Allow image-heavy units to appear in catalog/units even if sentence study is unsupported.
5. Preserve existing `sentence_count` for prose units.
6. Add mode availability metadata without breaking existing list cards.

**Tests to add or update:**

- text-heavy EPUB unit remains prose and sentence-study capable
- image-only XHTML unit is listed as image/page content instead of skipped
- unit status still works for prose units
- old article filtering behavior is covered by explicit compatibility tests

**Verification command:**

```powershell
uv run pytest tests/test_content_catalog_router_unit.py tests/test_epub_listing.py -v
```

### Phase 4: Introduce Stable Anchors While Preserving Sentence Indexes

**Goal:** Prepare progress, lookup, highlights, and review for page/region content without breaking current prose readers.

**Files:**

- Modify: `app/models/content/content_schemas.py`
- Modify: `app/api/routers/content_interfaces/content_bundle.py`
- Modify: `app/services/content/content_bundle_overlay_service.py`
- Modify: `apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx`
- Modify: `apps/mobile/src/features/reading/native/normalizeArticleNodes.ts`
- Test: `tests/test_content_bundle_router_unit.py`

**Implementation outline:**

1. Add optional `block_id` to block payloads.
2. Add optional anchor metadata for paragraph sentences.
3. Keep numeric `sentence_index` exactly as today for prose compatibility.
4. Add `metadata.has_stable_anchors` when anchors are emitted.
5. Make Web/Mobile ignore unknown anchor fields initially.
6. Later, switch lookup/progress internals to prefer anchors when available.

**Tests to add or update:**

- bundle includes stable anchor ids for prose blocks
- existing sentence flattening remains unchanged
- Web/Mobile type checks continue to accept bundle payloads

**Verification commands:**

```powershell
uv run pytest tests/test_content_bundle_router_unit.py -v
pnpm --filter @lumoralingo/web run typecheck
pnpm --filter @lumoralingo/mobile run typecheck
```

Use the actual package scripts if these script names differ in `package.json`.

### Phase 5: Clarify Progress Locator Semantics

**Goal:** Make EPUB progress explicit before page/comic/OCR content arrives.

**Files:**

- Modify: `app/models/learning/learning_orm.py`
- Create: Alembic migration under `alembic/versions/`
- Modify: `app/services/learning/progress_cursor_service.py`
- Modify: `app/api/routers/content_interfaces/reading.py`
- Modify: `app/services/content/content_bundle_overlay_service.py`
- Test: `tests/test_reading_router_unit.py`
- Test: `tests/test_content_bundle_router_unit.py`

**Implementation outline:**

1. Add a nullable JSON locator field or companion locator table.
2. Continue writing legacy `position_seconds` for existing clients.
3. For EPUB prose, write locator shape like:

```json
{
  "kind": "sentence",
  "source_id": "epub:book:0",
  "sentence_index": 42,
  "progress_count": 43
}
```

4. For future page content, reserve shape like:

```json
{
  "kind": "page",
  "source_id": "comic:chapter:0",
  "page_index": 7,
  "region_id": null
}
```

5. Bundle resume metadata should expose legacy sentence fields plus `metadata.resume_locator` when available.

**Tests to add or update:**

- start/heartbeat/end still write current EPUB sentence progress
- locator is written for EPUB prose
- legacy resume metadata still matches old behavior
- unknown/old cursors without locator still resume correctly

**Verification command:**

```powershell
uv run pytest tests/test_reading_router_unit.py tests/test_content_bundle_router_unit.py -v
```

### Phase 6: Add Image-Heavy EPUB Reader Contract

**Goal:** Represent image/fixed-layout EPUB units without forcing them into paragraph sentences.

**Files:**

- Modify: `app/models/content/content_schemas.py`
- Modify: `app/services/content_providers/epub_provider.py`
- Modify: `app/api/routers/content_interfaces/content_bundle.py`
- Modify: `apps/web/src/components/content/types.ts`
- Modify: `apps/web/src/components/reading/ReaderView.tsx`
- Modify: `apps/mobile/src/features/reading/native/NativeImageBlock.tsx`
- Test: backend bundle/catalog tests
- Test: Web/Mobile type checks

**Implementation outline:**

1. Add optional page/image metadata to image blocks:
   - width
   - height
   - page index
   - intrinsic aspect ratio
2. Add `metadata.content_profile = "image_pages"` for image-heavy units.
3. Web reader can initially render image pages with existing virtual image nodes.
4. Mobile must stop assuming fixed `aspectRatio: 1.6` when intrinsic dimensions are available.
5. Defer full comic reader UX to a later phase.

**Tests to add or update:**

- image-heavy EPUB bundle includes image blocks and page metadata
- prose EPUB rendering remains unchanged
- Mobile image component preserves intrinsic ratio when provided

**Verification commands:**

```powershell
uv run pytest tests/test_content_bundle_router_unit.py tests/test_epub_blocks.py -v
pnpm --filter @lumoralingo/web run typecheck
pnpm --filter @lumoralingo/mobile run typecheck
```

### Phase 7: MOBI/AZW Conversion Fallback

**Goal:** Support hard ebook formats without building a native MOBI reader.

**Files:**

- Create: `app/services/content/conversion/ebook_conversion_service.py`
- Modify: `app/services/content/source_subscription_downloads.py`
- Modify: source item schemas if additional format/artifact metadata is needed
- Test: conversion service unit tests

**Implementation outline:**

1. Treat MOBI/AZW/AZW3 as importable original artifacts.
2. Run external conversion to EPUB in a controlled job.
3. Store conversion status, output path, stderr/log excerpt, and checksum.
4. Feed converted EPUB into the existing EPUB manifest pipeline.
5. Preserve original artifact for download/export/provenance.

**Tests to add or update:**

- conversion command builder rejects unsafe paths
- successful conversion creates derived EPUB record/path
- failed conversion surfaces actionable error
- EPUB reader consumes converted artifact through the same access model

**Verification command:**

```powershell
uv run pytest tests -k "conversion or epub" -v
```

Narrow this command once exact test files exist.

### Phase 8: Local Comic/CBX Foundation

**Goal:** Establish page-based comic content separately from prose EPUB.

**Files:**

- Create new backend services under `app/services/content_providers/comic/`
- Modify content schemas only if shared `PageRef`/capabilities are introduced centrally
- Add Web/Mobile reader only after backend page contract is stable

**Implementation outline:**

1. Detect comic archive logical type separately from physical container.
2. Use magic bytes or safe library detection where feasible, not extension only.
3. Support ZIP/CBZ first; defer RAR/7Z if dependencies are not ready.
4. Preserve original archive.
5. List chapters/pages through `PageRef`.
6. Serve page bytes lazily.
7. Filter junk entries and prevent path traversal.
8. Add ComicInfo.xml metadata extraction after page serving is stable.

**Tests to add:**

- archive entry sorting
- junk file filtering
- path traversal rejection
- lazy page byte serving
- page count/page info APIs

### Phase 9: PageAnalysis/OCR/Translation Model

**Goal:** Add OCR as a derived analysis layer, not as reader-only state.

**Files:**

- Create ORM model for page analysis/artifacts
- Create service under `app/services/ai_tools/` or `app/services/content_analysis/`
- Add API routes only after model and job flow are clear

**Implementation outline:**

1. Store page hash and analyzer version.
2. Store objects with bbox, type, reading order, OCR text, translation text, confidence.
3. Make OCR jobs idempotent by page hash and analyzer version.
4. Render overlays later from stored objects.
5. Feed object text into lookup/TTS/review through `ContentAnchor`.

**Tests to add:**

- page analysis idempotency
- object ordering
- OCR result serialization
- translation cache invalidation when OCR changes

---

## Risk Register

### Persisted Progress Drift

Changing source ids or unit indexes can orphan progress, lookup logs, and review items.

Mitigation:

- Keep old source id shape until mapping/migration is explicit.
- Add tests that old source ids still resolve.
- Introduce internal structured refs before external source-id changes.

### Web/Mobile Contract Drift

Web and Mobile duplicate sentence token/highlight logic.

Mitigation:

- Keep bundle additions optional.
- Add shared type updates deliberately.
- Consider extracting token/highlight planning into `packages/shared` before major OCR/highlight changes.

### Large EPUB Memory Pressure

Eager image extraction will not scale to comic/fixed-layout books.

Mitigation:

- Prioritize lazy asset serving before image-heavy EPUB support.
- Add performance fixture tests when feasible.

### Access Control Regression

New asset/page APIs can bypass download/local access rules if not centralized.

Mitigation:

- Reuse `resolve_user_accessible_epub_filename` or an equivalent artifact access resolver.
- Add route-level tests for asset/page access.

### Overbuilding Before Product Need

There is a risk of building a mini-Calibre/Komga before learning-specific value is proven.

Mitigation:

- Build only enough structure to support stable learning anchors, lazy resources, and future page/OCR modes.
- Defer OPDS/Kobo/editor/fidelity-heavy work.

---

## Recommended Immediate Next Step

Start with Phase 1 and Phase 2 together as one design/implementation effort:

```text
EPUB manifest/spine parser
  + correct resource path resolution
  + lazy asset serving
  + compatibility facade through current EpubProvider
```

This gives the highest leverage because it fixes current EPUB correctness while also preparing image-heavy EPUB and future comic/OCR work.

Do not start with MOBI, full comic reader UI, or OCR UI. Those depend on the content/resource/anchor foundations being cleaner.

---

## Open Decisions

1. Should `ContentAnchor` be introduced only in bundle metadata first, or should it get a database representation in the same phase as progress locator work?
2. Should source id v2 be designed now, or should we first make current `epub:{item_id}:{unit_index}` fully consistent?
3. Should MOBI/AZW conversion be part of pre-public launch scope, or explicitly post-launch?
4. Should image-heavy EPUB use the existing Reading route initially, or should it route to a dedicated page reader once detected?
5. Should OCR PageAnalysis live under learning services, AI tools, or a new content analysis service boundary?

---

## Bottom Line

The current EPUB pipeline is already useful for prose learning, but it is built around a sentence-centric chapter model and an overloaded provider. Since LumoraLingo is still pre-public, the right move is to clean up internal content architecture now:

- spine-first EPUB parsing
- manifest/resource graph
- lazy asset serving
- explicit content profiles
- stable anchors
- typed progress locators
- page/OCR model prepared but not prematurely implemented

The strongest reference mix is:

- `komga` for EPUB/container structure
- `booklore` for backend resource delivery
- `calibre` for pipeline separation
- `Talebook` for MOBI/AZW conversion fallback
- `mihon`/`aniyomi`/`komikku` for image-heavy EPUB
- `seeneva-reader-android` for object-level OCR
