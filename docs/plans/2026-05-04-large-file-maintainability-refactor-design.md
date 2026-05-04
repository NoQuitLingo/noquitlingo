# Large File Maintainability Refactor Design

## Goal

Reduce maintenance risk in the largest hand-written web and mobile files without changing product behavior. This pass prioritizes clear ownership boundaries, smaller review surfaces, and safer future changes over line-count reduction for its own sake.

## Scope

Refactor candidates:

- `apps/web/src/views/NavDashboard.tsx`
- `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`
- `apps/web/src/views/player/UnifiedPlayerView.tsx`
- `apps/mobile/src/features/nav/screens/NavScreen.tsx`
- `apps/mobile/src/features/podcast/screens/PodcastHomeScreen.tsx`
- `apps/mobile/app/player/[sourceType]/[contentId].tsx`
- `apps/mobile/src/services/AudioService.ts`

Out of scope:

- Backend Python files; none currently exceed the audit threshold.
- Generated schema files such as `packages/api/src/schema.d.ts` and `apps/web/src/types/schema.d.ts`.
- Behavior rewrites, new features, audio/session state-machine redesigns, and generated type-chain changes.

## Approach

Use a phased low-risk refactor:

1. Extract pure builders, formatters, and small view-model functions first.
2. Extract presentation-only components next, keeping route/screen state and side effects in the parent.
3. Extract cohesive hooks only where state ownership is narrow and already well understood.
4. Keep timing-sensitive orchestration in place unless it can move as a single tested unit.

## Web Design

### Nav Dashboard

Extract route-local types, source-card builders, continue-item builders, and source-mode builders under `apps/web/src/views/navDashboard/`. Keep query-param synchronization, podcast collection redirects, shelf cache orchestration, discover rail geometry, and dashboard bootstrap ownership in `NavDashboard.tsx`.

### Podcast Feed Detail

Extract low-risk format helpers and episode-row/list presentation. Keep resume-episode URL coordination, transcript long-press behavior, local retranscription overrides, and playback state coordination in the parent until they have narrower tests.

### Unified Player

Only extract cohesive logic such as content loading or audiobook timeline progress if the hook boundary remains small. Keep focus replay refs/effects, inspector pause/resume, hotkey wiring, and collocation visible-range loading in the route component.

## Mobile Design

### Nav Screen

Extract pure builders and presentation sections while preserving account-scope reset, protected cover cache, route mapping, and podcast source special handling in `NavScreen.tsx`.

### Podcast Home

Extract pure tab helpers and tab presentation components. Keep route-param tab synchronization, OPML side effects, scoped downloads, favorites mutations, and intensive-listening status wiring in the parent.

### Unified Player Route

Extract route-local audio control, content derivation, and intensive podcast session tracking only as cohesive hooks. Keep interactive transcript rendering, inspector pause/resume, replay loop, and global `audioService.unload()` ownership visible in the route.

### Audio Service

Preserve the singleton public API. Extract only stable helpers/adapters that do not split the interlocking playback generation, command, session, Media3 PCM, lock-screen, or local-position state machines.

## Verification

Run targeted tests for changed web/mobile areas, then broader package checks where feasible:

- Web targeted nav/podcast/player tests when touched.
- Mobile targeted nav/podcast/player/audio tests when touched.
- `pnpm --filter @lumoralingo/web typecheck` and relevant web tests.
- `pnpm --filter @lumoralingo/mobile run lint:styles`, targeted mobile tests, and broader mobile checks when feasible.

Before committing, inspect the diff to confirm the changes are extraction-only and do not alter runtime contracts.
