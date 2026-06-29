# Mobile Sources Swipe Tabs Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add horizontal swipe navigation between Books, Comics, and Audio in mobile Sources.

**Architecture:** Reuse the mobile Review hub pager pattern in `SourcesScreen`: a gesture-driven animated strip, one pane per local source, and committed swipes that call the existing source-selection path. Keep `SourceShelfGrid` as the renderer and keep `SourceSelectorCard` as the tab control.

**Tech Stack:** Expo React Native, `react-native-gesture-handler`, `react-native-reanimated`, React Native Testing Library/Vitest.

---

### Task 1: Behavior Test

**Files:**
- Modify: `apps/mobile/src/features/sources/screens/SourcesScreen.behavior.test.tsx`

**Step 1: Mock gesture/reanimated if needed**

Add local test mocks only if existing test runtime cannot import `GestureDetector`, `Gesture`, or `Animated.View`.

**Step 2: Write the failing test**

Add a test that renders `SourcesScreen`, fires `onLayout` on `source-shelf-pager`, fires a left-swipe gesture end on the pager test node, and verifies `Comic One` is visible and the Comics tab is selected.

**Step 3: Run the focused test**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/sources/screens/SourcesScreen.behavior.test.tsx`

Expected: FAIL until pager behavior exists.

### Task 2: Sources Pager Implementation

**Files:**
- Modify: `apps/mobile/src/features/sources/screens/SourcesScreen.tsx`
- Modify: `apps/mobile/src/features/sources/screens/SourcesScreen.styles.ts`

**Step 1: Add gesture/reanimated imports**

Import `Gesture`, `GestureDetector`, `Animated`, `runOnJS`, `useAnimatedStyle`, `useSharedValue`, and `withSpring` matching `ReviewHubScreen`.

**Step 2: Add pager constants**

Use the same threshold, velocity, activation, vertical fail, edge resistance, and spring values as the Review hub, renamed for Sources.

**Step 3: Add pager state and helpers**

Track `panelWidth`, `sourceStripTranslateX`, and an `animatedSourceChangeRef`. Add `selectSourceWithMotion`, `resetSourcePanelPosition`, `commitSettledSource`, and `handleSourceSwipeRelease`.

**Step 4: Render pane strip**

Wrap the shelf grid in `GestureDetector`. Render one pane per source inside an animated horizontal strip. Use `accessibilityElementsHidden`, `importantForAccessibility`, and `pointerEvents` so only the active pane is reachable.

**Step 5: Add styles**

Add pager viewport, strip, and pane styles to `SourcesScreen.styles.ts`.

### Task 3: Verification

**Files:**
- None

**Step 1: Run focused behavior test**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/sources/screens/SourcesScreen.behavior.test.tsx`

Expected: PASS.

**Step 2: Run mobile typecheck**

Run: `pnpm --filter @lumoralingo/mobile typecheck`

Expected: PASS.
