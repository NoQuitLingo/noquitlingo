---
name: Mobile Adaptive Layout
description: Use for iPhone Duo display transfers, rotation, safe areas, content reflow, or upgrades to the native tab and list dependencies.
---

# Mobile adaptive layout

Treat folding, rotation and live text-size changes as **resizing the current
screen**. The same route, editor, playback session and reading position should
survive. Choose a layout from the usable space, not a device name or hinge state.
The Duo's inner display can be wide even when the device reports portrait.

Paths below are relative to [apps/mobile](../../apps/mobile/) unless noted.
[Mobile Architecture](mobile-architecture.md) owns feature behavior. For browser
viewport units and address bars see [Mobile Viewport Pitfalls (Web)](mobile-viewport-pitfalls.md).

## Choose the measurement that owns the layout

- **Window or full player:** take `useMobileWindowFrame()` and
  `useMobileWindowInsets()` from [mobileWindowInsets.tsx](../../apps/mobile/src/lib/mobileWindowInsets.tsx).
  `useBoundedViewport()` selects short-screen behavior, not the tab bar location.
- **Tab screen:** use [MobileTabScreen](../../apps/mobile/src/navigation/MobileTabScreen.tsx)
  and `useTabScrollPadding()`. If the viewport already ends above the dock,
  reserve only normal list spacing, not a second bar height.
- **Shelf:** use `useSafePaneWidth()` for the full pane or the list's `onLayout`
  for a narrower container. Subtract only gutters inside the measured rectangle.
- **Floating player, upload or notice:** use `useMobileOverlayLayout()` with the
  measured player height and upload clearance. The window's bottom inset alone
  cannot tell these overlays where the tab bar ends.
- **Full-window modal:** the presenting tab's React context may describe a
  smaller area. Use `modalSupportedOrientations`, `useModalFrame()` and
  `useModalInsets()` from `src/components/ui/modalLayout.ts`. For editors,
  `useIOSKeyboardInset()` matches the keyboard to the window and focused input.
  A hide/show pair during a transfer need not mean the user dismissed it.

`MobileWindowInsetProvider` pairs the root safe-area frame with window changes.
Only the focused tab reports its measured insets. A detached tab can report zero
or the old size; **equal** tab and window insets can be correct with a side rail.
A half-turn can swap physical edges without changing dimensions. Use
`getSafeSidePadding()` for physical padding rather than mirroring the measurements
in RTL. If only one pane is wrong, check its local bounds before changing the provider.

## Preserve the user's place

Capture a **content anchor** while the old layout is valid. Restore it against
newly measured content for the same source, filter and session. A resize can
clamp a scroll view to its end without a gesture. It must not save new reading
progress or pin the user there. A new drag, explicit jump or change of content
supersedes restoration. Keep scroll views and input owners mounted across sizes.

- **Shelves:** `src/components/library/useCoverGridLayout.ts` provides
  `useCoverGridRows` for FlatList and `useLegendCoverGrid` for LegendList. Keep
  the visible item key and clipped row fraction, or distance from the end. Row
  numbers change with column count. The two-column playlist grid is separate:
  `PodcastPlaylistCard` caps the parent width before its in-flow child applies
  `aspectRatio: 1`, avoiding a height derived from the uncapped percentage.
- **Reading:** `src/features/reading/native/` keeps the paragraph and the
  fractional position within it at the viewport center, or anchors a page or
  footer. Wait for new cells; an old scroll event cannot measure the new viewport.
- **Comics:** `ComicReaderScreen` keeps a page and fraction. Store zoom offsets
  relative to the artwork, not its surrounding margins.
- **PDF:** `WebViewPdfReaderScreen` owns the native frame. The served
  [web reader](../../apps/web/src/views/pdf/MobilePdfReaderView.tsx) restores
  the top page and fraction before paint. Verify the loaded web bundle as well
  as the binary; see [PDF Runtime](pdf-runtime.md).
- **Audio:** `NowPlayingLayout` chooses stacked or split presentation.
  `PodcastListenLayout` keeps transport controls reachable. Center the action
  scroller in its parent. Centering overflowing content inside the scroller
  can put both outer buttons beyond the scroll limits.
- **Dynamic Type:** use `ChromeText` or `LayoutText` from `src/components/ui/ChromeText.tsx`
  to update the label or its line metrics without remounting the editor, gesture
  or playback owner.

## What needs a native build

`plugins/with-scene-lifecycle.cjs` sets the iOS orientation policy during Expo
prebuild while the shared portrait setting remains for Android. Check the generated
scene startup and orientation declarations after an Expo template change. Review
`eas.json` for the selected iOS build image. Edit the plugin, not generated projects.

Two local Expo modules cover changes that can be visible **before** a JS layout
callback. `modules/mini-player-edge` measures the presenting iPhone window and
bridges temporary tab/dock offsets until React catches up. `modules/reading-end-anchor`
uses UIKit layout to follow a paragraph, row or footer as the viewport and virtual
spacers change. It also handles reflow decorations. Home, shelves and Stats use
its markers too. Keep optional capabilities and JS fallbacks for older clients.
Rebuild for changes to native modules, plugins or native patch code; refreshing
Metro or delivering JavaScript alone cannot exercise those changes.

## Why the four dependency patches exist

Use `patchedDependencies` in [pnpm-workspace.yaml](../../pnpm-workspace.yaml)
for exact versions and [patch files](../../patches/). The first two fixes run in
native code. The last two change different JS list engines, not the same list twice.
Each check below is a removal criterion, not a claim that all future releases need the patch.

### `react-native-screens` — missing side-tab buttons

UIKit can choose the tab layout while the host still has the previous panel's
bounds. The controller can have five tabs and a nonzero bar but no visible buttons.
`RNSTabsHostComponentView` sizes the controller before initial attachment and,
on iOS 27+, before a previously full-window host rejoins a resized window with
its parent still attached. A later JS layout cannot redo that initial decision.

**Check both paths:** cold-launch unfolded; then push a full-screen route from
closed landscape, turn upright, unfold and go back. All five icons must paint
and switch tabs. Retire only the relevant host changes: this patch also contains
independent iOS icon-provider and Android tab changes.

### `react-native-safe-area-context` — stale or reversed safe edges

UIKit can move the status area before the next JS event. Fabric can also update
native state without repeating its normal RTL style swap. The patch delivers
safe-area state immediately on iOS and resolves physical insets against the
correct logical padding and margin edges on Apple platforms. Adding screen-level
padding can hide one case and double the inset on the next update.

**Check timing and direction separately:** rotate through both sides in LTR and
RTL, including a same-size half-turn. Inspect the first readable frame and the
settled frame. Neither the toolbar nor its hit targets may cross the status area.

### `@react-native/virtualized-lists` — a reading anchor disappears

Rewrapping can move a paragraph completely outside FlatList's previous render
window. More overscan around the old position does not guarantee that the target
is mounted. The local `retainedCellRange` prop adds a bounded, inclusive range to
`VirtualizedList`'s render mask. `NativeReadingRenderer` and the FlatList branch
of `ReadingTocSheet` depend on it. Replace both uses and their type contract before
dropping this extension; a scroll command cannot measure an unmounted row.

**Check:** fold deep in a chapter, change text size during a fling, and open the
contents sheet on a late chapter. The passage, neighboring text and selected row
must be visible without a blank strip. A fresh drag must move away freely.

### `@legendapp/list` — empty rows after changing column count

A wider grid can become shorter than the old scroll range. LegendList may recycle
cells for that obsolete range or publish the new total height before the new cell
positions. The patch recalculates an out-of-bounds render range and commits the
extent with the positions in both `react-native.js` and `react-native.mjs`.
The app still chooses the item to restore; only the list controls which cells exist.

**Check:** use a long Books shelf and podcast subscription grid. Fold and unfold
at a partially clipped middle row and again near the last row. Verify the same
items or end gap, no blank viewport, and no snap back after a new drag.

## Retire or rebase a patch on upgrade

1. Confirm the installed source matches the baseline. A package version alone
   cannot identify a patch revision. Compare the patch hash in [pnpm-lock.yaml](../../pnpm-lock.yaml)
   with `node_modules/.pnpm/lock.yaml` when present. Inspect the affected method
   on the build host, e.g. both tab attachment paths, not just `didMoveToWindow`.
2. Compare the current behavior with the candidate lacking **one fix at a time**.
   Run its checks above with a rebuilt binary for native code or a fresh bundle
   for JS. Remove a fix only when the candidate preserves the behavior without it.
   If the failure returns, rebase the smallest necessary change and rerun the check.
3. Keep patch files and workspace mappings together. Regenerate the lockfile with
   `pnpm install` at the repository root. Confirm a clean `pnpm install --frozen-lockfile`
   applies the intended patches and `pnpm --filter @lumoralingo/mobile typecheck`
   accepts any changed interfaces. Neither command proves the UI behavior.

## Minimum regression coverage

- **One screen:** check closed, unfolded and short landscape. Include relevant
  state: a focused draft through keyboard transfer and real dismissal, playback
  through player open/close, both ends of the action row after bounce, or the
  chapter-end action above a mini-player.
- **Shared layout:** repeat the affected scenarios in both directions and return
  to the starting position. Exercise large text, RTL and Reduce Motion as relevant.
- **Framework upgrade:** run all four patch checks and smoke-test an ordinary
  iPhone and Android. Both JS list patches can affect non-Duo screens.

Compare motion, settled pixels and actual taps using [Visual Verification](visual-automation-verification.md).
Record the build, device or simulator, scenario and any unverified paths.
