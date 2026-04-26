# Mobile Web Parity Alignment Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Align the mobile app with the Web/Desktop product surface across review, podcast review, navigation, styling, shared primitives, and list performance.

**Architecture:** Implement six small vertical slices. Keep existing mobile routes and shared hooks where possible, add mobile-only wrappers for native layout, and use existing backend API contracts instead of adding backend behavior.

**Tech Stack:** Expo Router, React Native, NativeWind, shared `@lumoralingo/api`, `@lumoralingo/shared`, `@lumoralingo/store`, and existing mobile style audit.

---

### Task 1: Mobile Review Hub

**Files:**
- Modify: `apps/mobile/app/(tabs)/index.tsx`
- Modify: `apps/mobile/src/features/review/screens/ReviewScreen.tsx`
- Create: `apps/mobile/src/features/review/screens/ReviewHubScreen.tsx`
- Modify if needed: `apps/mobile/src/navigation/routes.ts`

**Steps:**
1. Add a mobile review hub component that fetches sentence queue, reading content-review queue, and podcast content-review queue.
2. Route the Review tab to the hub instead of direct sentence review.
3. Keep the existing sentence review screen reachable from the hub.
4. Deep link reading review items to mobile reading with `review_mode=content_review` params preserved.
5. Deep link podcast review items to the new podcast review route added in Task 2 or a temporary disabled state if Task 2 is not present yet.
6. Verify TypeScript/import correctness and run the mobile style audit.
7. Commit with message `feat: add mobile review hub`.

### Task 2: Mobile Podcast Review

**Files:**
- Create: `apps/mobile/app/review/podcast/[itemId].tsx`
- Create or modify: `apps/mobile/src/features/review/screens/PodcastReviewScreen.tsx`
- Modify: `apps/mobile/app/player/[sourceType]/[contentId].tsx`
- Modify if needed: `apps/mobile/src/navigation/routes.ts`

**Steps:**
1. Add a mobile podcast review screen using `/api/content-review/items/{itemId}`, `/signals`, `/sessions`, `/progress`, `/complete`, and `/abandon`.
2. Implement signal-key based reveal/progress state with a compact mobile layout.
3. Add complete and abandon actions returning to the Review podcast tab.
4. Wire the unified podcast player to enqueue podcast content-review items from unclear marks using `/api/content-review/podcast/{episodeId}/enqueue`.
5. Keep existing sentence review creation behavior available for explicit sentence-study actions only.
6. Run targeted checks and style audit.
7. Commit with message `feat: add mobile podcast review`.

### Task 3: Mobile Entry IA

**Files:**
- Modify: `apps/mobile/src/features/nav/screens/NavScreen.tsx`
- Modify: `apps/mobile/src/components/nav/NavCards.tsx`
- Modify if needed: `apps/mobile/src/navigation/routes.ts`
- Modify if needed: `apps/mobile/app/(tabs)/_layout.tsx`

**Steps:**
1. Keep the five-tab shell unchanged.
2. Add visible Home shortcuts or mode cards for Voice, Podcast, Audiobook, Weak Points, and Dictionary.
3. Ensure shortcuts map through mobile route helpers and not raw Web paths.
4. Preserve current Continue Learning, Collections, Source drill-in, and Discover rail behavior.
5. Run route/import checks and style audit.
6. Commit with message `feat: surface mobile parity entries`.

### Task 4: Mobile Token Alignment

**Files:**
- Modify: `apps/mobile/src/styles/tokens.ts`
- Modify: `apps/mobile/tailwind.config.js`
- Modify: `apps/mobile/app/(tabs)/_layout.tsx`
- Modify selected hotspots as needed.

**Steps:**
1. Align mobile semantic token constants with the Web Monochrome Library values.
2. Export reusable RGB/token helpers for alpha colors.
3. Replace hard-coded shell colors in tab layout and shared constants.
4. Avoid changing generated `packages/ui-tokens` output in this pass unless required for imports.
5. Run `pnpm --filter @lumoralingo/mobile run lint:styles` and capture the remaining hotspot counts.
6. Commit with message `style: align mobile semantic tokens`.

### Task 5: Mobile Surface And Safe-Area Primitives

**Files:**
- Create or modify: `apps/mobile/src/components/ui/SurfaceCard.tsx`
- Create: `apps/mobile/src/components/ui/SafeScreen.tsx`
- Create: `apps/mobile/src/components/ui/BottomSafeActionBar.tsx`
- Modify: `apps/mobile/src/features/review/screens/ReviewScreen.tsx`
- Modify: `apps/mobile/app/player/[sourceType]/[contentId].tsx`
- Modify selected source/podcast surfaces as time allows.

**Steps:**
1. Add small primitives for common mobile cards and safe-area-aware bottom actions.
2. Replace duplicated review/player surface styles first.
3. Remove high-risk NativeWind alpha classes from touched surfaces by using `StyleSheet` token helpers.
4. Keep layout behavior unchanged.
5. Run style audit and targeted import checks.
6. Commit with message `style: add mobile surface primitives`.

### Task 6: Mobile List Virtualization Hotspots

**Files:**
- Modify: `apps/mobile/app/player/[sourceType]/[contentId].tsx`
- Modify: `apps/mobile/app/audiobook/[bookId].tsx`
- Modify selected list surfaces in `apps/mobile/src/features/sources/screens/SourcesScreen.tsx` or `apps/mobile/app/(tabs)/podcast.tsx` if scope permits.

**Steps:**
1. Replace transcript/subtitle `ScrollView` plus `.map` rendering with `FlatList` or existing FlashList dependency.
2. Preserve active segment highlighting, selection, and scroll padding behavior.
3. Virtualize one large source or podcast list hotspot if the transcript changes are stable.
4. Run mobile style audit and targeted TypeScript/import checks.
5. Commit with message `perf: virtualize mobile learning lists`.

### Final Verification

**Steps:**
1. Run `pnpm --filter @lumoralingo/mobile run lint:styles`.
2. Run any targeted tests added during implementation.
3. Run `git status --short` to confirm no uncommitted work remains unless intentionally reported.
