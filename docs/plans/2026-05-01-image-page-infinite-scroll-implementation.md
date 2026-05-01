# Image Page Infinite Scroll Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a route-stable image-page reader that can pull/load previous and next EPUB image sections while preloading adjacent image assets.

**Architecture:** Keep the existing bundle API and TOC neighbor logic. The Web and Mobile readers fetch adjacent sections on demand, stitch them into the same scroll surface, and report progress against the source id of the currently visible image section.

**Tech Stack:** React, React Native, FlashList, TanStack Query API client utilities, Vitest.

---

### Task 1: Add Shared Loader Contract Tests

**Files:**
- Modify: `apps/web/src/components/reading/PageReadingRenderer.test.tsx`
- Modify: `apps/mobile/src/features/reading/native/NativePageReadingRenderer.test.tsx`

**Steps:**
1. Add failing tests for prepended/appended sections in one reader surface.
2. Assert next/previous section load callbacks fire instead of route navigation.
3. Assert image URLs for adjacent sections are present after loading.

### Task 2: Implement Web Stitched Sections

**Files:**
- Modify: `apps/web/src/components/reading/PageReadingRenderer.tsx`
- Modify: `apps/web/src/components/reading/ReaderView.tsx`

**Steps:**
1. Add a section model for current, previous, and next image-page bundles.
2. Fetch adjacent bundles lazily through the existing reading API.
3. Preserve the route while appending/prepending sections.
4. Preload nearby images from current and adjacent sections.
5. Report progress with section source id and page index.

### Task 3: Implement Mobile Stitched Sections

**Files:**
- Modify: `apps/mobile/src/features/reading/native/NativePageReadingRenderer.tsx`
- Modify: `apps/mobile/app/reading/[id].tsx`

**Steps:**
1. Extend FlashList data to include multiple section headers and image nodes.
2. Use top/bottom pull sentinels to load previous/next sections without route replacement.
3. Preload adjacent section images through `Image.prefetch`.
4. Report visible progress using the visible section source id.

### Task 4: Verify

**Commands:**
- `pnpm exec vitest run apps/web/src/components/reading/PageReadingRenderer.test.tsx apps/mobile/src/features/reading/native/NativePageReadingRenderer.test.tsx packages/shared/src/utils/epubToc.test.ts`
- `pnpm --filter @lumoralingo/web run typecheck`
- `pnpm --filter @lumoralingo/mobile run test`
- `pnpm --filter @lumoralingo/mobile run lint`
- `git diff --check`
