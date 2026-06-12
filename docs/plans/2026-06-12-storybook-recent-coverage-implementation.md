# Recent Storybook Coverage Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add focused Storybook coverage for recent chart toggles, podcast favorite grouping, cover overlay actions, and document the comic zoom review gap.

**Architecture:** Keep production behavior unchanged. Add fixture-friendly stories that import real production components or style constants, and document any behavior that is unsuitable for Storybook because it depends on native gestures or route/API state.

**Tech Stack:** React Storybook for Web, React Native Storybook for Mobile, existing generated design tokens and production components.

---

### Task 1: Web Chart And Favorite States

**Files:**
- Modify: `apps/web/src/stories/patterns/PlayerReviewPracticePerformance.stories.tsx`
- Modify: `apps/web/src/stories/components/Podcast.stories.tsx`

**Steps:**
1. Add a Web story state for study-time chart legend toggles using the real `StudyTimeChart` with fixture data and clear story framing.
2. Add a fixture-only grouped/collapsed podcast favorites surface that mirrors the production row visual state without importing the full route.
3. Keep all handlers local no-ops or local state.

### Task 2: Web Cover Overlay Actions

**Files:**
- Modify: `apps/web/src/stories/patterns/AuthAndLibraryStates.stories.tsx` or `apps/web/src/stories/components/WebSurfaces.stories.tsx`

**Steps:**
1. Add a small state matrix that uses `coverOverlayAction*` production classes.
2. Cover default, open menu, busy, completed, retry, and unavailable states.

### Task 3: Mobile Chart, Favorite, And Cover States

**Files:**
- Modify: `apps/mobile/src/storybook/patterns/PerformanceWidgets.stories.tsx`
- Modify: `apps/mobile/src/storybook/patterns/PodcastHomeSurfaces.stories.tsx`
- Create: `apps/mobile/src/storybook/components/CoverOverlayActions.stories.tsx`

**Steps:**
1. Add a Daily Trend story that frames the legend toggles as interactive controls.
2. Add a grouped favorites story with expanded and collapsed channel rows using lightweight fixture layout.
3. Add a Mobile cover overlay action state matrix using production token values and simple icon buttons.

### Task 4: Storybook Docs

**Files:**
- Modify: `docs/playbooks/storybook.md`

**Steps:**
1. Mention the new coverage in the current coverage section.
2. Add Mobile comic reader zoom/gesture Storybook limitations to intentional gaps.

### Task 5: Verification

**Commands:**
- `pnpm --filter @lumoralingo/web build-storybook`
- `pnpm --filter @lumoralingo/mobile storybook:check-generated`
- `git diff --check`

Run the feasible subset and record any blockers.
