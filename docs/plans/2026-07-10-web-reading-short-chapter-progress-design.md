# Web Reading Short-Chapter Progress Design

Status: Approved in conversation on 2026-07-10

## Problem

Desktop Web reading has two related failures when a short EPUB unit fits entirely inside a maximized window:

1. Opening the table of contents scrolls the current unit to the nearest list edge, which commonly leaves it at the bottom of the panel instead of centered with surrounding context.
2. A fully visible short unit can save only its first sentence, and the next short unit can save no progress at all after a TOC navigation.

The production reproduction used `Economics 101` from the Home `Pick up where you left off` entry. The relevant unit, `OFFICIAL RESERVES AND EXCHANGE RATE POLICY`, has six sentences. Production stored `anchor_index=0`, so the TOC rendered `1 / 6 = 17%`. The separate continue cursor still held `3 / 6`, proving that Web had moved the current-position record backward after resume. Subsequent reading events showed units 111 and 112 opening and closing without corresponding progress records.

## Root Causes

### TOC positioning

`ReadingTocPanel` opens with:

```ts
activeItemRef.current?.scrollIntoView({ block: "nearest" });
```

For a current item below the initial viewport, `nearest` aligns it to the bottom edge. The behavior is more noticeable in a maximized window and a long TOC.

### Non-scrollable prose progress

`getTopSentenceIndexFromContainer` returns the first sentence at or below the viewport top except when the container is both scrollable and at its bottom. When the entire unit fits in one viewport, the function does not enter the bottom branch and returns sentence zero even though every sentence is visible.

Mobile already treats a complete no-scroll viewport as the end of the unit. The existing EPUB progress design also specifies that Web should return the final visible sentence when all content fits, but the Web branch and regression test were never added.

### Tracker installation race

`ReadingMode.loadArticle` currently commits `selectedArticle` before awaiting shutdown of the previous tracker and installing the next tracker. The new renderer can therefore publish its one initial visible range while `trackerRef.current` is null. A long unit later emits scroll/range events and recovers; a short no-scroll unit does not, so it never creates a progress record.

### Resume release does not republish

During resume, `ReadingVirtualizedRenderer` suppresses progress while it centers the restored sentence. Releasing suppression only flips the guard. A no-scroll unit may not emit another range or scroll event afterward, so the settled anchor is not guaranteed to be published.

## Accepted Behavior

- A scrollable long unit saves the actual top-visible sentence during ordinary reading.
- A scrollable unit at its true bottom saves the final visible sentence.
- A unit whose full content fits in one viewport saves the final visible sentence and therefore reaches 100%.
- The result is consistent across maximized and smaller Desktop windows.
- A new unit has the correct tracker installed before its first visible-range report.
- Resume suppression is followed by one settled anchor report even when no user scroll occurs.
- Opening the TOC centers the current item when space permits; browser scroll bounds naturally constrain items near the beginning or end.

## Design

### 1. Center the active TOC item

Change the active-item auto-scroll in `ReadingTocPanel.tsx` from `block: "nearest"` to `block: "center"`. Keep the existing request-animation-frame timing, panel structure, click behavior, and styles.

### 2. Add complete no-scroll anchor semantics

Extend `getTopSentenceIndexFromContainer` in `ReadingVirtualizedRenderer.tsx` to distinguish:

- ordinary scrollable position;
- scrollable true bottom;
- complete no-scroll content where `scrollHeight <= clientHeight + 1` and container geometry is available.

Both true-bottom and complete-no-scroll cases return the final visible sentence. Ordinary positions continue returning the first sentence at or below the viewport top, with the existing fallback for a sentence crossing the top boundary.

This is a narrow parity fix with Mobile. It must not change Virtuoso overscan, list rendering, or ordinary long-unit tracking.

### 3. Publish after resume settles

When restore suppression is released, clear `restoreActiveRef` and schedule one more top-anchor publication. This publication uses the same geometry function, so a restored no-scroll unit reports its final visible sentence while a long unit reports its settled visible position.

### 4. Install the tracker before mounting the next article

Reorder the relevant part of `ReadingMode.loadArticle`:

1. Fetch and prepare the requested bundle.
2. Flush and end the previous tracker.
3. Recheck `isUnmountedRef` and `articleLoadEpochRef`.
4. For normal Reading mode, construct, install, and start the new tracker for the requested source.
5. Recheck the load epoch after any asynchronous tracker start work and dispose a stale tracker through the existing cleanup path.
6. Commit the new `selectedArticle` and related reader state only while the matching tracker is installed.

Content Review mode remains tracker-free by design. Rapid TOC selections continue to use the existing load epoch so only the last request can install a tracker and article.

### 5. Keep the existing persistence boundary

Do not change `ReadingTracker`, the content progress API, database schemas, or backend monotonicity rules. A user may intentionally scroll backward and make an earlier sentence the current resume position, so the backend must not blindly keep the maximum anchor.

Successful progress PUTs continue to emit `notifyContentProgressChanged`. `ReadingMode` continues to refresh the unit-status response and rebuild TOC progress labels from the canonical backend totals.

## Historical Data

No production data migration or one-off mutation is required. Existing incorrect or missing short-unit progress self-heals when the affected unit is opened under the corrected client because the final visible sentence is reported and persisted.

## Tests

### `ReadingVirtualizedRenderer.test.tsx`

- Add a no-scroll container with all six sentences visible and assert index 5.
- Keep the ordinary top-visible test unchanged.
- Keep the scrollable true-bottom test unchanged.

### Reading renderer behavior

- Cover a restored short unit where suppression releases without a user scroll and assert that a settled anchor is republished.

### `ReadingMode.behavior.test.tsx`

- Use a deferred previous `end()` to reproduce a slow progress flush.
- Navigate to a second unit and assert that its first renderer report reaches the new tracker rather than a null or stale tracker.
- Cover rapid consecutive loads so an obsolete tracker cannot replace the latest one.

### `ReadingTocPanel.behavior.test.tsx`

- Spy on `scrollIntoView` and assert `{ block: "center" }` for the current item.

### Verification commands

```powershell
pnpm --filter @lumoralingo/web test -- ReadingVirtualizedRenderer ReadingTocPanel ReadingMode
pnpm --filter @lumoralingo/web test:ui -- ReadingTocPanel ReadingMode
pnpm --filter @lumoralingo/web test
pnpm --filter @lumoralingo/web test:ui
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint
```

## Acceptance Criteria

- A six-sentence unit that fits in a maximized Desktop viewport persists `anchor_index=5` and shows `Done` after navigation.
- The following short unit creates progress without requiring a scroll event.
- Restoring into a short unit does not regress the saved position to sentence zero.
- Long-unit ordinary and bottom tracking retain their current behavior.
- The active TOC row opens centered when scroll bounds permit.
- No backend, database, Mobile, Electron preload, or IPC changes are introduced.

## Non-Goals

- Redesigning the TOC panel.
- Changing how percentages are calculated from canonical `current_index / total`.
- Making all reading progress monotonic.
- Migrating historical production progress rows.
- Adding an Electron-shell E2E for a behavior owned by the Web SPA.
