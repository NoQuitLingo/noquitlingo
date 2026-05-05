# Web Visual Reading Full Loop Design

Date: 2026-05-05

## Goal

Make local ZIP/CBZ comics a first-class Web reading loop in LumoraLingo through a `Visual Reading` Collection, an immersive comic reader, unified Continue Learning, and reading progress/stat tracking.

This phase is not about AI comic understanding or broad file-format support. It is about making image-based English reading feel intentional, resumable, and integrated with the rest of the learning product.

## Product Decision Summary

- The Collection name is `Visual Reading`.
- Phase 1 content scope is Comics only, backed by the existing `comic` source type.
- The Collection is visible by default, even when no readable comics exist.
- Broken or invalid comic archives are visible as problem cards instead of hidden.
- Continue Learning is one content card per book/episode/comic, not one card per mode.
- Clicking a Continue card resumes the last mode, content, and position.
- Continue cards may expose small secondary mode actions, but the primary action is resume.
- Continue Learning is globally sorted by recency across source types.
- Continue progress displays both percent and native semantics, such as `Page 12/184`.
- Continue aggregation belongs on the backend through `/api/content/continue`.
- Visual Reading stats count reading time and pages read.
- Visual Reading active time is based on an interaction window, not page-visible time.
- Phase 2 is Mobile and tablet Visual Reading.
- Phase 3 is experience and operations.
- Assistive OCR/AI and format expansion are later experiments.

## Current Backend Contract

The comic backend is already protocol-ready:

- `GET /api/content/catalog/comic` lists comic items.
- `GET /api/content/units/comic/{item_id}` returns the single comic unit.
- `GET /api/content/bundle?source_id=comic:{item_id}:0` returns image blocks and `metadata.page_refs`.
- `GET /api/content/asset?source_id=comic:{item_id}:0&path=pages/{index}` serves page bytes.
- `GET /api/content/progress?source_type=comic&source_id=comic:{item_id}:0` loads page progress.
- `PUT /api/content/progress` saves `{ kind: "page", index }` anchors.

Client rules stay strict:

- Treat `pages/{index}` as opaque.
- Do not use ZIP entry names in clients.
- Use `buildContentAssetUrl(sourceId, assetPath)` for comic page images.
- Use backend `ContentProgress` as the resume source of truth.
- Tolerate missing optional metadata, dimensions, thumbnails, and roles.

## Information Architecture

`Visual Reading` becomes a default `/nav` Collection alongside Reading, Podcast, and Audiobook.

The Collection is first-class in IA, but intentionally narrow in content:

- It contains Comics in Phase 1.
- It does not contain PDF in Phase 1.
- It does not contain MOBI/AZW in Phase 1.
- It does not contain image-heavy EPUB in Phase 1.
- It does not imply remote comic source subscriptions in Phase 1.

The Collection title should be `Visual Reading`, not `Comics`, because the long-term product idea is image-based reading. The visible item cards can still use clear comic language and format badges such as `CBZ` or `ZIP`.

## Collection Behavior

The Visual Reading Collection should show local comic archives from `GET /api/content/catalog/comic`.

Readable comic cards should show:

- Cover thumbnail when available.
- Title.
- Page count.
- Format badge.
- Resume state when progress exists.
- Progress percent when available.
- Native progress text such as `Page 12/184`.

Invalid comic cards should show:

- File name or best available title.
- `Unreadable` or `Needs attention` status.
- A concise reason when available.
- No primary reader action.
- A calm explanation that the file is visible because LumoraLingo found it but cannot read it.

Empty Collection state should show:

- A clear explanation that Visual Reading currently supports local ZIP/CBZ comics.
- The local comic directory if it is safe and appropriate to show.
- A short instruction to add `.cbz` or `.zip` comic archives.
- No fake content, no remote discovery, and no AI promise.

## Routes

Use a product-facing route shape:

- `/comic` for the thin Visual Reading launcher if a route-level page is needed.
- `/comic/:itemId` for the Web comic reader.

The route uses `itemId` from the comic catalog `id`. The reader derives the backend source identity internally as `comic:${itemId}:0`.

Do not use these in Phase 1:

- `/comic?source_id=...`
- `/comic/:itemId/:page`
- ZIP filename routes
- Archive entry routes

Page index belongs to reader state and backend progress. It should not become the primary product URL identity.

## Reader Experience

The reader is a dark immersive canvas, not a text renderer page with image blocks.

The page image is the product surface:

- Center the current page.
- Let the image dominate the viewport.
- Keep chrome quiet and minimal.
- Preserve a clear Back action.
- Show a subtle page counter such as `12 / 184`.
- Use a dark loading canvas or skeleton instead of noisy spinners.

Navigation should support:

- Left and right arrow keys.
- Space and Shift+Space.
- Click or tap zones for previous and next page.
- An accessible control surface for users who do not use keyboard shortcuts.

Fit behavior should be simple:

- Default to a comfortable fit mode suitable for full-page reading.
- Support `fit width` and `fit page` if implementation cost is low.
- Do not add complex zoom, pan, spread, or panel mode in Phase 1.

The reader should preload adjacent pages:

- Current page.
- Previous page.
- Next page.

Do not preload the whole archive.

## Progress And Resume

Progress source of truth is backend `ContentProgress`.

Reader behavior:

- Load existing progress on open.
- Start at saved page when present.
- Start at page 0 when no progress exists.
- Update local page state immediately on page turn.
- Save page progress with a debounce after page changes.
- Flush progress on unmount or pagehide when feasible.

Progress payload:

```json
{
  "source_type": "comic",
  "source_id": "comic:{item_id}:0",
  "anchor": {
    "kind": "page",
    "index": 12
  }
}
```

Progress display:

- Percent: `index + 1` divided by total page count.
- Native label: `Page {index + 1}/{page_count}`.
- Continue card should show both percent and native label.

## Unified Continue Learning

Continue Learning should become a unified backend-owned content resume model across EPUB, Podcast, Audiobook, and Visual Reading.

For Comics, `/api/content/continue` should emit one card per comic with saved progress.

The card represents the content, not a separate mode instance:

- Primary action resumes the last comic reading state.
- Source type maps to the Visual Reading Collection.
- Path opens `/comic/{itemId}`.
- Progress percent uses page progress.
- Native progress uses `Page x/y`.
- Cover image uses `thumbnail_url` or the cover asset URL resolved through backend-origin helpers.

Continue sorting:

- Sort all resource types globally by last meaningful progress/activity time.
- Do not group by Collection in Phase 1.
- Do not pin Visual Reading above other content types.

Secondary mode actions:

- The card model should allow small secondary actions for other source types.
- Comics do not need secondary actions in Phase 1.
- The primary action remains resume.

## Reading Time And Page Stats

Visual Reading should count reading time and pages read.

Reading time should use an interaction-window rule:

- Page turn starts or extends active reading time.
- Keyboard navigation starts or extends active reading time.
- Tap or click navigation starts or extends active reading time.
- Fit-mode or reader-control interaction starts or extends active reading time.
- Long inactivity stops active time accumulation.
- Page visibility alone is not enough to count active reading time.

Pages read should track meaningful page progression:

- Count unique pages viewed in a session when feasible.
- Avoid inflating counts from rapid back-and-forth navigation.
- Use current page progress for resume, but use session activity for page-read analytics.

The initial stats model should stay modest:

- Add Visual Reading time to reading/study analytics only with explicit source type metadata.
- Preserve the ability to distinguish Visual Reading from EPUB reading.
- Do not make comics eligible for sentence-level study stats.

## Error States

Collection-level errors:

- Catalog load failure shows a retry state.
- Empty catalog shows instructions, not an error.
- Invalid archives show problem cards.

Reader-level errors:

- Missing item returns to a recoverable not-found state.
- Empty or invalid comic shows an unreadable state.
- Page image failure offers retry and page index context.
- One bad page should not make the whole app feel broken.

The tone should be factual and calm. Avoid blaming users for bad files.

## Product Copy

Collection title:

```text
Visual Reading
```

Collection subtitle:

```text
Image-based stories and comics with saved page progress.
```

Empty state copy:

```text
Add local ZIP or CBZ comics to start visual reading. LumoraLingo will save your page progress across sessions.
```

Invalid archive label:

```text
Unreadable archive
```

Continue native progress:

```text
Page 12/184
```

## Non-Goals

Do not implement in Phase 1:

- Mobile reader.
- OCR.
- AI page explanation.
- Translation.
- Dictionary overlays.
- Manual word lookup from the comic reader.
- Sentence Study for comics.
- Panel-by-panel mode.
- Double-page spread.
- Bookmarks or annotations.
- RAR/7z/CBR support.
- PDF support.
- MOBI/AZW support.
- Remote comic sources.
- Source subscription management for Visual Reading.
- Complex library search, sort, tags, collections, favorites, or edit actions.

## Phase Plan

### Phase 1: Web Visual Reading Full Loop

Intent: make local Comics a complete Web product loop.

Scope:

- `Visual Reading` Collection in `/nav`.
- Comics-only Collection content.
- Empty Collection state.
- Invalid archive problem cards.
- `/comic` launcher if needed by route structure.
- `/comic/:itemId` immersive Web reader.
- Page progress and resume.
- Unified Continue Learning support.
- Reading time and pages-read stats.

Success criteria:

- Users can discover Visual Reading from `/nav`.
- Users can see local comics or a helpful empty state.
- Users can open a readable comic and start reading quickly.
- Users can leave and resume from Continue Learning.
- Progress survives refresh and navigation.
- Invalid archives are understandable and do not break the Collection.
- Reader page turns feel immediate with adjacent preload.

### Phase 2: Mobile And Tablet Visual Reading

Intent: bring the proven Visual Reading loop to the natural comic reading devices.

Scope:

- Mobile Visual Reading Collection entry.
- Native mobile comic reader.
- Resume sync with backend progress.
- Tap zones and gestures.
- Memory-safe page image windowing.
- Tablet-friendly layout.

Non-goals:

- OCR.
- AI.
- New formats.
- WebView shortcut if it compromises native quality.

### Phase 3: Experience And Operations

Intent: make Visual Reading a durable reading habit.

Scope:

- Reading history improvements.
- Recently-read ordering.
- Better stats surfaces for pages and time.
- Optional reading goals.
- Collection polish.
- Empty and invalid state refinements.

Non-goals:

- Format expansion as a substitute for engagement.
- AI as a rescue tactic.

### Phase 4: Assistive Learning Experiment

Intent: add learning help only after visual reading behavior is established.

Possible scope:

- User-initiated OCR on current page or selected region.
- `Help me understand this` for a page or bubble.
- Dictionary/explanation only after OCR confidence is good enough.
- Clear uncertainty handling.

Non-goals:

- Always-on OCR.
- Full-page auto translation by default.
- Bulk OCR of whole archives.
- Sentence Study conversion.

### Phase 5: Format Expansion

Intent: expand content only when it unlocks retained Visual Reading usage.

Possible scope:

- CBR/RAR/7z after dependency and threat-model review.
- PDF as a separate Visual Document Reader track.
- MOBI/AZW conversion through the EPUB pipeline.

Non-goals:

- Turning LumoraLingo into a universal file viewer.
- Mixing PDF/MOBI concerns into the comic reader core.

## Open Implementation Questions

- Should `/comic` be a standalone launcher page, or should Visual Reading Collection open the launcher surface inside `/nav` first?
- Should Continue Learning require a backend schema extension for native progress labels, or can it use existing metadata fields?
- Should Visual Reading active time reuse the existing reading tracker infrastructure or get a small source-type-specific tracker?
- Should invalid archive reasons be normalized by backend for stable UI copy?
- Should pages-read analytics count unique pages per session or forward progress only?

## Bottom Line

Phase 1 should ship the full Visual Reading loop, not just a hidden reader. The product promise is simple: local comics are a first-class visual reading resource, progress is saved, and the next session appears naturally in Continue Learning.

Everything else waits until this loop feels reliable and worth repeating.
