# EPUB Client Profile Sync Design

**Status:** Approved design direction, pending implementation plan

**Date:** 2026-04-30

**Goal:** Sync Web and Mobile readers with the completed EPUB content foundation so prose EPUBs keep the current learning experience while image-heavy/fixed-layout EPUBs get an honest page-oriented reading path instead of being forced through the prose sentence reader.

**Primary decision:** Do the smallest useful client adaptation now. Use backend-emitted `content_profile`, `progress_unit`, `capabilities`, stable block anchors, and `resume_locator`; do not start MOBI/AZW, CBX, OCR, or online comic work in this phase.

---

## Context

The pre-public EPUB foundation is implemented in recent commits after `41f9d8f0ede1fab84f5a7abac75385bc479c6b65`:

- EPUB parsing is spine-first.
- EPUB resources are resolved through manifest-backed lazy asset serving.
- Units carry `content_profile` and `progress_unit` metadata.
- Bundle blocks carry optional `block_id` and `anchor_id`.
- Reading progress can store typed `locator` data while preserving legacy sentence progress.
- Sentence Study is gated by `supports_sentence_study`.

The current Web and Mobile clients already preserve several of these fields, but the user experience is still prose-first. Image-heavy and fixed-layout EPUB units can enter Reading, but they do not yet get a page reader model.

External research from `C:\workspace\books-reading` supports this split:

- Use server-owned content/resource delivery like `booklore` and `komga`.
- Keep prose EPUB and page/image content as separate reader pipelines sharing library/access/progress infrastructure.
- Avoid one reader component that owns parsing, OCR, progress, and learning state.
- Defer OCR and comic source work until stable page identities and page reader behavior exist.

Research constraints:

- `booklore`, `calibre`, `koodo-reader`, `Audiobookshelf`, and several other references are GPL/AGPL/high-risk for direct reuse. Use them as architecture references only.
- `komga` and `Talebook` are safer code-level references by license, but this client work still uses LumoraLingo-native code and existing project utilities.
- For page-oriented EPUBs, the important borrowed behavior is reader dispatch plus page/resource model discipline, not third-party reader code.

Scope decision for this design:

- This is a **pre-public EPUB client sync** phase.
- Do not implement MOBI/AZW, CBX/CBR, online comic sources, OCR, translation overlays, or a full generic `PageRef` API yet.
- Keep extension points compatible with those later systems by not baking page mode into prose sentence state.

---

## Current Client State

### Already Good Enough

- Web reading normalization preserves `block_id` and `anchor_id` in `apps/web/src/components/reading/readingNodes.ts`.
- Mobile native reading normalization preserves `block_id` and `anchor_id` in `apps/mobile/src/features/reading/native/normalizeArticleNodes.ts`.
- Web image assets use `buildContentAssetUrl(...)` and continue to route through `/api/content/asset`.
- Mobile image assets use `buildReadingAssetUrl(...)` and append token fallback for protected content assets.
- Web and Mobile both gate Sentence Study through `isSentenceStudyCapableBundle` or `isSentenceStudyCapableArticle`.
- Existing prose resume uses `metadata.resume_sentence_index` and remains valid for sentence-based EPUB units.

### Remaining Mismatch

- `content_profile=image_pages` or `fixed_layout` still renders through prose-oriented reading containers.
- Web image blocks are wrapped in prose width and typography assumptions.
- Mobile image blocks use a fixed `aspectRatio: 1.6`, which is wrong for manga pages, scans, fixed-layout pages, and many illustrated EPUBs.
- Web and Mobile normalized image nodes currently drop `page_index`, `image_width`, and `image_height`, even though backend payloads include them.
- Reading lists mostly present units as sentence/word content, even when a unit is page-oriented.
- Clients receive `metadata.resume_locator`, but only consume `resume_sentence_index`.
- Prose-only tools such as collocation controls and sentence interaction remain visible in contexts where there may be no meaningful sentence stream.

---

## Absorbed Patterns From `books-reading`

### Keep Reader Dispatch Explicit

References:

- `Audiobookshelf` dispatches EPUB, MOBI, PDF, and comic readers instead of forcing all book files through one component.
- `komga` separates reflowable EPUB from fixed/image-oriented reader surfaces.

LumoraLingo adaptation:

- Keep the existing prose reader for prose EPUBs.
- Add a separate page renderer for backend-classified page-oriented EPUB units.
- Share library, access control, asset URL, and progress infrastructure rather than sharing rendering internals.

### Keep Resource Delivery Server-Owned

References:

- `booklore` and `komga` expose reader-facing resource APIs while keeping archive/container details server-side.
- `Talebook` demonstrates simple ZIP-member serving, but its global base-url style is not a fit for LumoraLingo.

LumoraLingo adaptation:

- Continue using `/api/content/asset` through `buildContentAssetUrl(...)` and `buildReadingAssetUrl(...)`.
- Do not let Web or Mobile parse EPUB containers or construct raw internal resource URLs.
- Store/progress against stable source ids, block ids, anchor ids, and page indexes rather than environment-specific URLs.

### Respect Spine/Page Order

References:

- `mihon`, `aniyomi`, and `komikku` parse EPUB package/spine order before extracting image references for manga-style EPUBs.
- The root research warns against archive-entry order for EPUB image pages.

LumoraLingo adaptation:

- Trust backend ordered `blocks`; do not reorder image blocks client-side by filename or asset path.
- Preserve `page_index` from backend as metadata for resume/debug/display, not as the only ordering source.

### Defer The Full PageRef/OCR System

References:

- The comic research recommends a future `PageRef + PageAnalysis` model for local/remote comics and OCR overlays.
- It also recommends object-level OCR rather than whole-page OCR.

LumoraLingo adaptation:

- Do not build OCR or comic source concepts into this EPUB client phase.
- Keep the page renderer narrow enough that a future generic page reader can replace or absorb it.

---

## Design Principles

1. **Preserve the prose reader.** Do not rewrite `ReadingVirtualizedRenderer`, `NativeReadingRenderer`, or sentence-learning flows for normal prose EPUBs.
2. **Dispatch by backend metadata.** The client should choose reader behavior from `metadata.content_profile`, `metadata.progress_unit`, and `metadata.capabilities`, not from filename or image count guesses.
3. **Page mode consumes existing blocks.** This phase should use existing `image` blocks and `/api/content/asset`; it should not introduce a CBX/page API yet.
4. **Prose tools stay prose-only.** Sentence Study, collocations, sentence inspector, and sentence-based review signals should only appear when the bundle supports sentence study or has usable sentences.
5. **Progress remains compatible.** Keep writing sentence progress for prose. Add page-locator parsing on the client, but only write page progress if the backend contract is introduced in a later implementation plan.
6. **No OCR assumptions.** Do not build OCR overlays or region interactions now. Leave stable extension points for them.
7. **No third-party reader code.** Use source projects as behavior references only unless a future license review explicitly approves code reuse.

---

## Reader Dispatch

Add a small shared reader mode classifier used by Web and Mobile.

Inputs:

- `bundle.metadata.content_profile`
- `bundle.metadata.progress_unit`
- `bundle.metadata.capabilities.supports_sentence_study`
- `bundle.sentence_count`
- `bundle.blocks`

Output:

```ts
type EpubClientReaderMode = "prose" | "page";
```

Rules:

- `content_profile === "image_pages"` -> `page`
- `content_profile === "fixed_layout"` -> `page`
- `progress_unit === "page"` -> `page`
- `progress_unit === "region"` -> `page` for now, because region-level OCR UI is deferred
- `content_profile === "mixed"` -> `prose` if it has usable paragraph sentences, otherwise `page`
- missing metadata -> `prose` for backward compatibility

The classifier should live in shared code if both clients can consume it cleanly. If shared typing is not ready, duplicate a tiny internal helper first and consolidate later.

Recommended shared helper location:

- `packages/shared/src/utils/contentReaderMode.ts`

Suggested exported helpers:

- `getEpubClientReaderMode(input): "prose" | "page"`
- `getEpubUnitMetricLabel(unit, context): string`
- `parseResumeLocator(metadata): ParsedResumeLocator | null`

The helpers should accept loose structural types so Web and Mobile can use them without forcing a broad API schema refactor.

---

## Web Design

### Prose Path

Keep the current path unchanged:

- `ReaderView`
- `ReadingVirtualizedRenderer`
- `SentenceBlock`
- collocation loading
- sentence inspector
- reading tracker sentence progress

### Page Path

Add a lightweight page renderer under Web reading components.

Suggested component:

- `apps/web/src/components/reading/PageReadingRenderer.tsx`

Responsibilities:

- Consume ordered `image` blocks from the bundle.
- Resolve each image with `buildContentAssetUrl(article.id, block.image_path)`.
- Render pages in source order with a page-like layout.
- Support tap/click to open the existing image lightbox.
- Use `block.image_width` and `block.image_height` when present to set aspect ratio.
- Preserve `block.page_index`, `block.block_id`, and `block.anchor_id` on rendered elements for future resume/debug hooks.
- Fall back to natural image dimensions after load if dimensions are missing.
- Provide a clear empty state if no image pages exist.

Initial layout:

- Desktop: centered scroll column, max width wider than prose, image `max-height` near viewport height, preserve aspect ratio.
- Mobile web: fit width, vertical scrolling, no prose typography wrapper.
- Use existing theme tokens and avoid adding a new design language.

Toolbar changes in page mode:

- Hide Sentence Study button.
- Hide collocation controls.
- Hide wordbook count and marker mode if no text sentences are available.
- Keep back/navigation and image zoom.
- Optionally show `Page content` or `Image pages` metadata.

Progress in page mode:

- In this design phase, page mode may be read-only for progress or reuse existing Reading session only when a sentence stream exists.
- Do not fake sentence progress from page index.
- Parse `resume_locator` so page mode can eventually scroll to `page_index`.
- Do not start sentence-based reading tracker for pure page mode when there are no sentences; otherwise it creates misleading progress and study-time semantics.
- Do not write page progress until a backend request contract for page/region locator updates exists.

---

## Mobile Design

### Prose Path

Keep the current path unchanged:

- `apps/mobile/app/reading/[id].tsx`
- `NativeReadingRenderer`
- `NativeParagraphBlock`
- sentence anchor registry
- dictionary lookup sheet
- collocation level control
- existing reading tracker behavior

### Page Path

Add a lightweight native page renderer.

Suggested component:

- `apps/mobile/src/features/reading/native/NativePageReadingRenderer.tsx`

Responsibilities:

- Consume ordered image nodes or image blocks.
- Use `FlashList` for page lists, matching current list-performance practice.
- Build image URLs through `buildReadingAssetUrl(...)`.
- Use `image_width / image_height` for aspect ratio when available.
- If dimensions are missing, use a safe fallback ratio but do not force `1.6` for all pages.
- Use React Native `Image` initially to avoid adding dependencies in this pre-public phase; isolate the renderer so `expo-image` or tiled/subsampled rendering can replace it later.
- Preserve image tap-to-lightbox.

Toolbar changes in page mode:

- Hide Study button.
- Hide collocation switch.
- Hide marker mode and lookup list unless text overlays exist in a later OCR phase.
- Keep back button and source title.

Progress in page mode:

- Read `resume_locator` defensively.
- If `resume_locator.kind === "page"`, allow initial scroll to that page once page progress writes exist.
- Until backend page progress writes are implemented, page mode should not claim precise resume support.
- Do not reuse the sentence tracker for pure page mode unless a text sentence stream exists.

Mobile image-node normalization must preserve:

- `page_index`
- `image_width`
- `image_height`

---

## List And Entry Design

Reading unit lists should stop describing every unit as sentence content.

Add display helpers for unit metadata:

```ts
function getEpubUnitKindLabel(unit): string {
  if (unit.content_profile === "image_pages") return "Image pages";
  if (unit.content_profile === "fixed_layout") return "Fixed layout";
  if (unit.content_profile === "mixed") return "Mixed content";
  return "Prose";
}
```

Metric display rules:

- Prose with sentences: `N sentences`
- Prose with words only: `N words`
- Image pages: `Image pages`
- Fixed layout: `Fixed layout`
- Mixed with sentences: `Mixed · N sentences`
- Mixed without sentences: `Mixed content`

Sentence Study lists should continue filtering unsupported units. Reading lists should preserve unsupported units because Reading is the correct entry point for page content.

Affected areas:

- Web `UnifiedArticleListView`
- Web reading and sentence-study article item types
- Mobile `UnifiedArticleListMobile`
- Mobile article list tests
- Nav/source mode detail where it summarizes EPUB source capability

---

## Resume Locator Handling

Add a tiny client-side parser for `metadata.resume_locator`.

Accepted current shape:

```json
{
  "kind": "sentence",
  "source_id": "epub:book:0",
  "sentence_index": 12,
  "progress_count": 13,
  "total_sentences": 120,
  "progress_unit": "sentence"
}
```

Future page shape to tolerate:

```json
{
  "kind": "page",
  "source_id": "epub:book:0",
  "page_index": 4,
  "progress_count": 5,
  "total_pages": 32,
  "progress_unit": "page"
}
```

Behavior:

- Prefer `resume_locator.kind === "sentence"` over legacy `resume_sentence_index` when both are valid.
- Fall back to `resume_sentence_index` for old payloads.
- Accept `resume_locator.kind === "page"` without throwing, but only use it for initial page-mode scroll when the renderer supports it.
- Ignore unknown locator kinds safely.
- Do not invent page progress writes in the client until the backend request contract exists.

Initial parser output:

```ts
type ParsedResumeLocator =
  | { kind: "sentence"; sentenceIndex: number }
  | { kind: "page"; pageIndex: number }
  | null;
```

---

## Error And Empty States

Page mode should not silently render a blank article.

States:

- No image blocks: show `This EPUB unit is page-oriented, but no readable pages were found.`
- Asset load error: show a per-page error placeholder with retry by reloading the image URL.
- Unauthorized asset: rely on existing token fallback; if it still fails, show image error without crashing the whole reader.
- Unsupported region locator: open at top and continue reading.

---

## Testing Strategy

### Web Unit Tests

- Reader mode classifier chooses `page` for `image_pages`, `fixed_layout`, `progress_unit=page`, and `progress_unit=region`.
- Classifier keeps legacy/missing metadata as `prose`.
- List label helper displays image/fixed/mixed labels instead of `0 sentences`.
- Reading node normalization preserves `page_index`, `image_width`, and `image_height` for image blocks.
- Resume parser prefers sentence locator, falls back to legacy sentence index, and tolerates page locator.
- Page renderer uses `buildContentAssetUrl` and preserves block order.
- Prose renderer path still receives the same props for prose bundles.

### Mobile Unit Tests

- `UnifiedArticleListMobile` displays page-oriented labels in Reading mode.
- Sentence Study filtering still excludes unsupported image-heavy units.
- Native normalization preserves `page_index`, `image_width`, and `image_height` for image nodes.
- Native page renderer builds authenticated asset URLs.
- Native page renderer uses provided dimensions for aspect ratio.
- Resume parser accepts sentence locator, falls back to legacy sentence index, and ignores unknown locator kinds.

### Manual Checks

- Prose EPUB: Reading, lookup, collocations, Study button, resume all behave as before.
- Image-heavy EPUB: opens in page mode, images are not distorted, Study button is absent.
- Mobile real device: page images fit width and do not produce excessive blank space.
- Desktop/web backend override: image asset URLs still resolve through backend origin and token fallback.

---

## Non-Goals

- MOBI/AZW conversion.
- CBZ/CBR/7Z local comic import.
- Online comic sources.
- Generic `PageRef` / `PageAnalysis` model.
- OCR, translation overlays, region selection, or object-level TTS.
- Source id v2 migration.
- Replacing sentence progress persistence with anchor-based persistence.
- Redesigning the prose reader.

---

## Recommended Implementation Order

1. Add shared or duplicated reader-mode and unit-label helpers with tests.
2. Preserve image page metadata in Web/Mobile normalized nodes.
3. Add defensive `resume_locator` parser and use it for sentence resume first.
4. Update Web/Mobile list labels and prose-only toolbar gating.
5. Add Web page renderer and route image-heavy bundles to it.
6. Add Mobile native page renderer and route image-heavy bundles to it.
7. Run Web typecheck/tests and Mobile tests/lint.

This order keeps the existing prose reader stable while making image-heavy EPUBs honest and usable enough for pre-public testing.

---

## Open Decisions

1. Should `mixed` content default to prose when it has any sentences, or only when sentence count crosses the current prose threshold?
2. Should page mode expose a minimal page counter in the toolbar for beta users?
3. What backend API shape should eventually write page/region progress locators?

Resolved for this phase:

- Do not write page progress until the backend request contract exists.
- Do not add `expo-image` as part of this pre-public client sync.
- Do not introduce generic comic `PageRef` or OCR models yet.

---

## Bottom Line

The client does not need a broad EPUB rewrite. It needs a narrow dispatch layer and a page-oriented rendering path so backend-classified image/fixed-layout EPUB units are not squeezed through the sentence-centric prose experience. This preserves LumoraLingo's strongest current learning flow while preparing the client for future CBX and OCR work.
