# Visual Reading Experience And Operations Phase 3 Design

Date: 2026-05-05

## Goal

Turn Visual Reading from a working Web/Mobile comic reader into a durable reading habit through clearer history, stronger resume surfaces, better stats visibility, completion semantics, and local-library operational polish.

Phase 3 is not about adding AI, OCR, translation, or new file formats. It is about helping users keep reading, understand their progress, and trust the local Visual Reading library when files are missing, broken, completed, or stale.

## Context

Phase 1 delivered the Web loop:

- `Visual Reading` Collection on Web.
- Comics-only Collection content.
- Web comic reader.
- Unified Continue Learning for comics.
- Comic page progress.
- Comic reading time and page stats.
- Empty and invalid archive states.

Phase 2 delivered the Mobile loop:

- Mobile `Visual Reading` Collection.
- Mobile comic launcher/list.
- Native Mobile comic reader.
- Web/Mobile comic progress sync.
- Mobile route mapping for `/comic` paths.
- Mobile comic asset URL handling.
- Mobile reader state and image load configuration.

Current implementation signals:

- Backend `/api/content/continue` includes comic continue items.
- Backend performance aggregation includes `source_type=comic` reading time and progress metrics.
- Web and Mobile both map `source_type=comic` to `Visual Reading`.
- Completed comics are hidden from Continue Learning.
- Web and Mobile have dedicated comic reader and library screens.

Phase 3 should build on this without changing the core source protocol.

## Product Intent

Visual Reading should now answer three user questions clearly:

1. What can I continue right now?
2. What have I already read or completed?
3. What is wrong with my local library, if anything?

The product should feel less like a feature demo and more like a reading habit system:

- Recently read items are easy to find.
- Completed items do not clutter Continue Learning but remain discoverable.
- Reading time and page progress feel meaningful.
- Broken files are diagnosable.
- Web and Mobile tell the same story.

## Scope

Implement in Phase 3:

- Visual Reading recent/history surfaces.
- Completed comic visibility outside Continue Learning.
- Resume-first ordering in Visual Reading libraries.
- Better stats surfaces for Visual Reading time and pages.
- Clear progress/completion semantics.
- Local-library operational states and refresh/rescan UX.
- Cross-platform copy and state consistency.
- Focused analytics events for Visual Reading operations.

Do not implement in Phase 3:

- OCR.
- AI explanation.
- Translation.
- Dictionary overlays.
- Manual word lookup.
- PDF/MOBI/RAR/7z.
- Remote comic sources.
- Source subscription management for Visual Reading.
- Complex user-created collections/tags/favorites.
- Bookmarks or annotations.
- Panel mode.
- Double-page spread.

## Continue Learning Boundary

Continue Learning remains a short, action-oriented resume surface.

Rules:

- Show in-progress comics with meaningful saved progress.
- Hide completed comics from Continue Learning.
- Primary tap resumes the last saved page.
- Sort globally by recency across all content types.
- Preserve native progress text such as `Page 12/184`.
- Do not use Continue Learning as a full reading history.

Completed comic rule:

- A comic is completed when progress reaches the final page or backend marks it complete through explicit completion semantics.
- Completed comics leave Continue Learning.
- Completed comics remain visible in Visual Reading library/history.
- Completed comics can be reopened from page 1 or from the final page depending on the reader's local affordance.

If explicit completion state is not persisted yet, Phase 3 should define the smallest durable model instead of inferring completion forever from `anchor_index == page_count - 1`.

## Visual Reading Library Experience

The Visual Reading library should become resume-first, not catalog-first.

Recommended ordering:

1. In-progress comics sorted by last read time.
2. Unread readable comics sorted by catalog order or title.
3. Completed comics, visually marked as completed.
4. Problem archives, grouped or marked clearly.

Card states:

- `Continue`: has saved progress and is not complete.
- `New`: readable with no saved progress.
- `Completed`: finished, available to reread.
- `Unreadable`: invalid or empty archive.

Card fields:

- Cover.
- Title.
- Format.
- Page count.
- Last read time when available.
- Progress percent and `Page x/y` when in progress.
- Completed badge when complete.
- Problem reason when unreadable.

Avoid Phase 3 bloat:

- No search unless local libraries are already large enough to justify it.
- No tags.
- No favorites.
- No manual edit metadata.
- No user-created shelves.

## Reading History

History is distinct from Continue Learning.

Continue Learning answers:

```text
What should I resume now?
```

History answers:

```text
What have I read recently, including completed items?
```

Phase 3 history can start as a section inside Visual Reading rather than a new global route:

- `Recently read` section.
- `Completed` section.
- Optional `Problem files` section.

Do not create a global all-content history system in Phase 3 unless existing backend models make it nearly free. The first durable history surface should be Visual Reading-specific.

## Stats Surface

Visual Reading stats should be visible but modest.

Recommended Phase 3 stats:

- Visual Reading time over the selected period.
- Pages read over the selected period.
- Comics in progress.
- Comics completed.
- Recent reading streak contribution if the app already has a general study streak.

Stats should preserve source identity:

- Do not merge Visual Reading into EPUB reading without label.
- Do not count comics as Sentence Study.
- Do not imply page count equals sentence or word count.
- Do not over-rank page reading against audio minutes or text chapters.

Performance dashboard behavior:

- If a chart already has study-time categories, add or expose Visual Reading as a category.
- If adding a category makes charts crowded, prefer a detail card over forcing another visual series.
- Show native metrics like `pages read` where they make sense.

## Active Time Semantics

Keep Phase 1/2 active-time semantics:

- Page turn extends active time.
- Reader tap/keyboard/gesture interaction extends active time.
- Fit/control interaction extends active time.
- Long inactivity stops active time.
- Page visibility alone does not count.

Phase 3 should make this operationally trustworthy:

- Clamp activity deltas to existing backend limits.
- Avoid duplicate Web/Mobile event writes for the same interaction.
- Keep session-local unique page counts where feasible.
- Do not inflate pages read from rapid back-and-forth page turns.

## Completion Semantics

Completion needs a product definition.

Recommended definition:

- A comic becomes complete when the user reaches the final page and remains there or navigates past the last page intentfully.
- Simply opening the final page through a restored corrupted progress state should not necessarily count as a new completion event.
- Completion should be idempotent.

Completed item behavior:

- Hide from Continue Learning.
- Show completed badge in Visual Reading.
- Allow reread.
- Rereading can update last read time without removing completed status unless the user explicitly restarts progress.

Open decision for implementation:

- Reuse existing `ContentProgress` with metadata/completion derivation, or add explicit completion state to a cursor/progress model.
- Prefer the smallest model that remains stable across Web and Mobile.

## Local Library Operations

Visual Reading is local-first, so operational clarity matters.

Phase 3 should improve:

- Refresh/reload catalog affordance.
- Empty state instructions.
- Problem archive diagnosis.
- Stale file behavior when a file disappears.
- Clear distinction between `no comics found` and `catalog failed to load`.

Problem archive states:

- `Unreadable archive`: invalid ZIP/CBZ or corrupt file.
- `No readable image pages`: archive exists but has no supported pages.
- `Unsupported format`: discovered file is outside Phase 3 support if surfaced.
- `Missing file`: progress/history exists but catalog item is gone.

Do not add file-management actions in Phase 3:

- No delete file.
- No rename file.
- No move file.
- No metadata editing.

## Web And Mobile Consistency

Cross-platform invariants:

- Same Collection name: `Visual Reading`.
- Same item states: New, Continue, Completed, Unreadable.
- Same progress label format: `Page x/y`.
- Same source path semantics: `/comic/{itemId}` maps to native route on Mobile.
- Same completion and Continue hiding rules.
- Same high-level stats meanings.

Allowed platform differences:

- Web can use keyboard-first shortcuts.
- Mobile can use tap zones and gestures.
- Tablet can use larger canvas layout.
- Web can expose denser diagnostic text.
- Mobile can keep problem states more compact.

## Analytics And Diagnostics

Phase 3 should track enough to judge Visual Reading health without over-instrumenting.

Useful events:

- Open Visual Reading Collection.
- Open comic.
- Resume comic from Continue.
- Complete comic.
- Encounter unreadable archive card.
- Retry catalog load.
- Page image load failure.
- Reader session active duration bucket.

Avoid logging:

- Raw local file paths.
- ZIP entry names.
- Full archive metadata that may contain private names.
- Per-page high-frequency events without aggregation.

## Backend Considerations

Phase 3 may require small backend additions, but should avoid broad schema churn.

Candidate backend needs:

- A durable completion marker for comics if current progress-only derivation is insufficient.
- Continue Learning support for excluding completed comics while preserving history.
- Visual Reading history query if existing catalog/progress data is not enough.
- Performance response fields for Visual Reading time and pages.
- Normalized problem archive reason strings.

Backend should remain source-type aware:

- Keep `source_type=comic` explicit in progress, activity, history, and performance rows.
- Do not merge comics into EPUB internals.

## Non-Goals

Do not implement in Phase 3:

- OCR.
- AI.
- Translation.
- Dictionary lookup.
- PDF/MOBI/RAR/7z.
- Remote source discovery.
- User-managed folders/shelves.
- Favorites.
- Tags.
- Bookmarks.
- Annotations.
- Social/sharing features.
- A universal all-format file manager.

## Acceptance Criteria

Phase 3 is complete when:

- Continue Learning only shows in-progress Visual Reading items.
- Completed comics are discoverable in Visual Reading but hidden from Continue.
- Web and Mobile show consistent Visual Reading item states.
- Visual Reading library is resume-first.
- Users can distinguish New, Continue, Completed, and Unreadable items.
- Stats show Visual Reading time and pages without confusing them with Sentence Study.
- Empty, catalog error, invalid archive, and missing-file states are clear.
- Refresh/reload behavior is available and understandable.
- Web/Mobile progress and completion semantics remain consistent.
- No OCR/AI/format expansion work slips into the phase.

## Suggested Verification

Automated verification should cover:

- Continue item filtering for completed comics.
- Visual Reading card state derivation.
- Resume-first sorting.
- Completion state derivation or persistence.
- Performance aggregation fields for comic time/pages.
- Problem archive reason mapping.
- Web and Mobile route mapping for completed/in-progress items.

Manual verification should cover:

- New comic.
- In-progress comic.
- Completed comic.
- Invalid archive.
- Empty local library.
- Missing file after progress exists.
- Web progress visible on Mobile.
- Mobile completion visible on Web.
- Stats after a short active reading session.

## Open Decisions

- Should completed comics stay in the main Visual Reading grid or move to a collapsed `Completed` section?
- Should rereading a completed comic create a new in-progress state or keep completed while updating last read?
- Should Visual Reading history be a dedicated API or derived from catalog plus progress/activity data?
- Should problem archive reasons be fully backend-normalized before UI work starts?
- Should pages-read count unique pages per local session or forward page advancement only?

## Bottom Line

Phase 3 should make Visual Reading feel operationally complete. Users should always know what to continue, what they have completed, what is new, and what is broken.

If Phase 3 succeeds, Visual Reading becomes a trustworthy habit surface. Only then should assistive learning or format expansion compete for roadmap priority.
