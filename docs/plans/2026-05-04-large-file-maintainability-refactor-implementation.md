# Large File Maintainability Refactor Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Reduce maintenance risk in the largest hand-written web and mobile files by extracting pure helpers, presentation sections, and cohesive hooks without changing behavior.

**Architecture:** Keep route/screen files as composition roots. Extract deterministic view-model builders and display-only components first, then move only narrow side-effect hooks where ownership is cohesive and existing behavior contracts are preserved.

**Tech Stack:** React, React Native, Expo Router, TypeScript, Vite, Vitest, existing LumoraLingo API/store/shared packages.

---

## Task 1: Web Nav Pure Builders

**Files:**

- Create: `apps/web/src/views/navDashboard/types.ts`
- Create: `apps/web/src/views/navDashboard/sourceCards.ts`
- Create: `apps/web/src/views/navDashboard/continueItems.ts`
- Create: `apps/web/src/views/navDashboard/sourceModes.tsx`
- Modify: `apps/web/src/views/NavDashboard.tsx`

**Steps:**

1. Move route-local type aliases and interfaces from `NavDashboard.tsx` into `types.ts`.
2. Move `safeTitle`, `buildEpubCoverMap`, and collection source-card derivation into `sourceCards.ts`.
3. Move continue-item derivation into `continueItems.ts`.
4. Move source-mode derivation into `sourceModes.tsx`, preserving icon components and EPUB sentence-study capability gating.
5. Keep query-param synchronization, podcast redirect/open overlay, shelf cache, discover rail geometry, and dashboard bootstrap orchestration in `NavDashboard.tsx`.
6. Run targeted nav tests if the extraction changes behavior-sensitive helpers.

Expected verification:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/navDashboard/loadDashboardBootstrap.test.ts src/views/navDashboard/dashboardRequestState.test.ts src/views/navDashboard/epubDetailRequests.test.ts src/views/navDashboard/podcastRoutePreload.test.ts src/views/navDashboard/shelfCoverHydration.test.ts src/views/navDashboard/coverCard.test.tsx src/utils/navEmptyState.test.ts src/utils/navNoHistoryRouting.test.ts src/api/navDashboard.test.ts
```

## Task 2: Web Podcast Feed Presentation

**Files:**

- Create: `apps/web/src/views/podcast/podcastFeedFormat.ts`
- Create: `apps/web/src/views/podcast/PodcastEpisodeListItem.tsx`
- Modify: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`

**Steps:**

1. Move `formatDuration`, `formatDate`, `formatFileSize`, and small error/message formatters into `podcastFeedFormat.ts`.
2. Extract the episode row/card JSX into `PodcastEpisodeListItem.tsx` with explicit props for already-computed state and handlers.
3. Keep feed loading, resume-episode URL handling, transcript local overrides, transcript press handlers, and playback coordination in `PodcastFeedDetailView.tsx`.
4. Do not change local transcription/retranscription behavior.

Expected verification:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/podcast/PodcastFeedDetailView.transcript-action.test.tsx src/views/podcast/podcastFeedProgressFilter.test.ts src/views/podcast/podcastPlaybackAction.test.ts src/views/podcast/runPodcastLocalTranscriptionFlow.test.ts src/components/podcast/transcriptStatus.test.ts
```

## Task 3: Web Unified Player Narrow Hooks

**Files:**

- Create: `apps/web/src/views/player/useUnifiedPlayerBundle.ts`
- Modify: `apps/web/src/views/player/UnifiedPlayerView.tsx`

**Steps:**

1. Extract content loading state and bundle normalization into `useUnifiedPlayerBundle.ts` only if the hook can preserve current API calls and resume-position merge behavior exactly.
2. Keep focus replay refs/effects, word inspector pause/resume, hotkey wiring, body scroll lock, and collocation visible-range loading in `UnifiedPlayerView.tsx`.
3. If extraction becomes too invasive, stop after Task 2 for web player and leave a note in the final summary.

Expected verification:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/player/UnifiedPlayerView.test.ts src/views/player/UnifiedPlayerPodcastSession.test.tsx src/views/player/usePodcastSessionLifecycle.test.ts src/views/player/podcastAudioSource.test.ts src/views/player/podcastResumePosition.test.ts src/views/player/useSubtitleOffset.test.ts
```

## Task 4: Mobile Nav Builders and Sections

**Files:**

- Create: `apps/mobile/src/features/nav/navDashboardBuilders.ts`
- Create: `apps/mobile/src/features/nav/components/NavHomeSections.tsx`
- Modify: `apps/mobile/src/features/nav/screens/NavScreen.tsx`

**Steps:**

1. Extract pure builders such as `buildCollectionSources`, `buildContinueItems`, `buildDiscoverMarqueeItems`, and `buildSourceModes` into `navDashboardBuilders.ts` with explicit inputs.
2. Extract display-only sections into `NavHomeSections.tsx` where prop shapes stay small and readable.
3. Keep account-scope reset, protected cover cache, route mapping, podcast source special handling, and navigation handlers in `NavScreen.tsx`.
4. Preserve explicit React Native style fallbacks and protected cover URL behavior.

Expected verification:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/nav src/components/nav src/utils/mobileRouteMapper.test.ts src/navigation/routes.test.ts
```

## Task 5: Mobile Podcast Home Helpers and Tabs

**Files:**

- Create: `apps/mobile/src/features/podcast/podcastHomeHelpers.ts`
- Create: `apps/mobile/src/features/podcast/screens/PodcastHomeTabs.tsx`
- Modify: `apps/mobile/src/features/podcast/screens/PodcastHomeScreen.tsx`

**Steps:**

1. Extract pure helpers such as `readStringParam`, tab normalization, download size formatting, clock formatting, progress percentage, recently-played filtering, and favorite grouping/sorting.
2. Extract tab presentation components into `PodcastHomeTabs.tsx`, keeping data fetching and mutations in `PodcastHomeScreen.tsx`.
3. Keep route-param tab synchronization, OPML import/export side effects, scoped download selection, favorite mutations, and intensive-listening status wiring in the parent.
4. Preserve podcast style guardrails and account-scoped download behavior.

Expected verification:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/podcast src/utils/podcastPlaylists.test.ts src/utils/podcastFeedAccess.test.ts
pnpm --filter @lumoralingo/mobile run lint:styles
```

## Task 6: Mobile Unified Player Hooks

**Files:**

- Create: `apps/mobile/src/features/player/useUnifiedPlayerContent.ts`
- Create: `apps/mobile/src/features/player/useInlineExpoAudioPlayer.ts`
- Create: `apps/mobile/src/features/player/usePodcastIntensiveSessionTracking.ts`
- Modify: `apps/mobile/app/player/[sourceType]/[contentId].tsx`

**Steps:**

1. Extract source validation, podcast/audiobook query setup, title/playback URL, and segment derivation into `useUnifiedPlayerContent.ts`.
2. Extract route-local `expo-audio` player setup, teardown, status subscription, play/pause, seek, and optimistic state into `useInlineExpoAudioPlayer.ts`.
3. Extract route-local intensive podcast session lifecycle into `usePodcastIntensiveSessionTracking.ts`, preserving start-on-play, pause ingest, heartbeat, completion, and unmount end behavior.
4. Keep interactive segment rendering, inspector pause/resume, replay loop, unclear-mark actions, and global `audioService.unload()` visibility in the route.
5. Do not add Live CC controls to intensive playback and do not import `expo-av`.

Expected verification:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/player/useUnifiedPlayerLocalState.test.tsx src/features/player/mobileUnifiedPlayerLayout.test.ts src/features/player/mobilePlayerLabels.test.ts src/services/PodcastSessionTracker.test.ts src/utils/noExpoAvDependency.test.ts
```

## Task 7: Mobile AudioService Stable Helpers

**Files:**

- Create: `apps/mobile/src/services/audioServiceHelpers.ts`
- Modify: `apps/mobile/src/services/AudioService.ts`

**Steps:**

1. Extract pure metadata normalization, duration/rate clamping, and scoped position-key helper logic only.
2. Keep `AudioService` singleton public API unchanged.
3. Do not split playback generation, command IDs, Media3 PCM path, session sequence/token state, lock-screen control ownership, or local position timers.
4. Preserve Android Media3 PCM vs Expo sample behavior for Live CC.

Expected verification:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/services/AudioService.test.ts src/features/podcast/mobileLiveCaptionController.test.ts src/features/podcast/downloadScope.test.ts src/utils/noExpoAvDependency.test.ts
```

## Task 8: Final Verification and Commit

**Files:**

- All modified files from Tasks 1-7.

**Steps:**

1. Run targeted tests from touched tasks.
2. Run package checks where feasible:

```powershell
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/mobile run lint:styles
pnpm --filter @lumoralingo/mobile run test:mobile
```

3. Inspect `git diff` for accidental behavior changes.
4. Commit with a concise refactor message after verification.

## Guardrails

- Do not use a git worktree in this repository.
- Do not refactor generated schema files.
- Do not move timing-sensitive state machines piecemeal.
- Do not change API contracts, route paths, account-scoped storage keys, or podcast progress authority.
- Do not use `expo-av`.
- Keep extracted React Native components on explicit style fallbacks where existing code relied on them.
