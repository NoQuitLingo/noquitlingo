# Article Review Complete Next Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Completing an Article Review should open the next due article when one exists, and only return to the Review hub when the article queue is empty.

**Architecture:** Keep scheduling authority on the existing complete endpoint. After completion, clients refresh the reading content-review queue, skip the just-completed item, and navigate to the next item route. Button labels make the action explicit as complete plus next.

**Tech Stack:** React web, Expo React Native, shared `contentReviewApi`, Vitest and React Native Testing Library.

---

### Task 1: Web Completion Navigation

**Files:**
- Modify: `apps/web/src/components/reading/ReadingMode.tsx`
- Test: `apps/web/src/components/reading/ReadingMode.behavior.test.tsx`

**Steps:**
1. Add a failing behavior test for completing article review and navigating to the next due reading item.
2. Implement a small helper path in `handleCompleteContentReview`: after complete succeeds, fetch `/api/content-review/reading/queue?limit=2`, choose first item whose `id` differs from current `reviewItemId`, and navigate to its content review URL.
3. Fall back to `/review?tab=reading` when no next item exists or queue refresh fails.
4. Change complete button copy to `Complete & Next`.

### Task 2: Mobile Completion Navigation

**Files:**
- Modify: `apps/mobile/app/reading/[id].tsx`
- Modify/Test as needed: `apps/mobile/src/features/reading/native/ReadingReviewSheet.tsx`, `ReadingReviewSheet.behavior.test.tsx`

**Steps:**
1. Add route-selection helper or focused test if current screen tests are too heavy.
2. After `contentReviewApi.completeItem`, fetch `contentReviewApi.getQueue("reading", 2)`, skip current item, and `router.replace` the next review route.
3. Fall back to the reading Review tab when no next item exists or queue refresh fails.
4. Change sheet button copy to `Complete & Next`.

### Task 3: Verification

**Commands:**
- `pnpm --filter @lumoralingo/web test -- ReadingMode.behavior.test.tsx`
- `pnpm --filter @lumoralingo/mobile test -- ReadingReviewSheet.behavior.test.tsx`
- Existing targeted backend/shared tests from the queue fix if touched behavior overlaps.
