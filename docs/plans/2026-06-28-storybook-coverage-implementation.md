# Storybook Coverage Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Close the verified high-value Storybook coverage gaps without forcing full route, API, media, or native-service surfaces into Storybook.

**Architecture:** Prefer real exported presentational components and fixture data. Where a screen is heavily coupled to auth, router, API, WebView, or native recording/playback, add stories for existing child surfaces or extract the smallest reusable presentational piece.

**Tech Stack:** Web Storybook with React/Vite, Mobile React Native Storybook, Vitest/Jest guardrails, pnpm scripts.

---

### Task 1: Fix Mobile Dictionary Fixture

**Files:**
- Modify: `apps/mobile/src/storybook/patterns/MobileLearningPatterns.stories.tsx`

**Steps:**
1. Update the dictionary fixture to use `inspectorData.sources[].entries`.
2. Add explicit loading and empty states if they fit the existing story file.
3. Verify with mobile typecheck or Storybook generated check.

### Task 2: Add Web Coverage For Verified Surfaces

**Files:**
- Modify or create stories under `apps/web/src/stories/**`
- Prefer existing components under `apps/web/src/components/**` and `apps/web/src/views/**`

**Steps:**
1. Add `AppTopNavTabList` desktop/mobile stories.
2. Add Reading stories for `PageReadingRenderer` and `RecommendModal` using stable fixtures.
3. Add Voice stories for `ScaffoldPanel` and any lightweight voice surface that can render without media services.
4. Add Podcast child-surface stories where existing components are directly importable.
5. Add Source Library fixture coverage only where it can avoid route/provider coupling.

### Task 3: Add Mobile Sources And Settings Coverage

**Files:**
- Create/modify stories under `apps/mobile/src/storybook/patterns/**`

**Steps:**
1. Add stories for `SourceSelectorCard`, `SourceShelfGrid`, and `SourcesScreenParts`.
2. Add stories for `DictionarySourceSettingsSection` states.
3. Regenerate RN Storybook requires.

### Task 4: Strengthen Storybook Guardrails

**Files:**
- Modify: root scripts/workflows as needed
- Modify: `apps/mobile/src/utils/noExpoAvDependency.test.ts` if needed

**Steps:**
1. Add Storybook test to the frontend/mobile workflow or root CI path.
2. Extend mobile Storybook dependency boundary tests for direct dev dependency mistakes.
3. Keep PWA Storybook behavior aligned with existing scripts.

### Task 5: Verify And Commit

**Commands:**
- `pnpm --filter @lumoralingo/mobile storybook-generate`
- `pnpm --filter @lumoralingo/mobile storybook:check-generated`
- `pnpm --filter @lumoralingo/web build-storybook`
- Targeted typecheck/lint/tests based on touched files
- `git status`, `git diff`, `git log --oneline -10`, then commit all intended changes.
