# Mobile Unified Player Phase 2 Design (MVP)

Last updated: 2026-03-27

## 1. Problem

Mobile route `apps/mobile/app/player/[sourceType]/[contentId].tsx` is currently a redirect shell.
Web unified player has richer intensive-learning interactions and clearer capability boundaries.

## 2. Phase 2 MVP Goal

Deliver a true mobile unified player capability envelope for podcast + audiobook intensive learning, with minimum parity on learning-critical interactions.

MVP target interactions:

1. study basket add/remove
2. unclear mark + revisit workflow
3. focus replay (current sentence / short segment)
4. subtitle offset control
5. collocation level switch consistency

## 3. Non-Goals (Phase 2)

- Pixel parity with web UI
- All advanced desktop/web debug affordances
- New backend protocol redesign

## 4. Proposed Architecture

### 4.1 Route Layer

- Keep route shape: `/player/[sourceType]/[contentId]`
- Replace redirect-only behavior with a renderer switch:
  - `sourceType=podcast` -> mobile unified intensive player shell + podcast adapter
  - `sourceType=audiobook` -> mobile unified intensive player shell + audiobook adapter

### 4.2 Shared Player Shell

Add mobile component module (proposed):

- `apps/mobile/src/components/player/MobileUnifiedPlayerShell.tsx`

Responsibilities:

- render top-level controls and transcript pane
- own focus replay + subtitle offset local state
- call adapter methods for play/pause/seek/current sentence
- emit analytics hooks (Phase 3 integration)

### 4.3 Source Adapters

Add adapter interface (proposed):

- `apps/mobile/src/components/player/adapters/types.ts`

```ts
export interface MobileUnifiedPlayerAdapter {
  sourceType: "podcast" | "audiobook";
  title: string;
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  subtitleOffsetMs: number;
  setSubtitleOffsetMs: (ms: number) => void;
  play: () => Promise<void>;
  pause: () => Promise<void>;
  seekTo: (sec: number) => Promise<void>;
  replayCurrentFocus: () => Promise<void>;
  getCurrentSentence: () => {
    sentenceId: string;
    text: string;
    startSec?: number;
    endSec?: number;
  } | null;
}
```

Adapters:

- `PodcastUnifiedPlayerAdapter` bridges existing `podcast/intensive` capabilities.
- `AudiobookUnifiedPlayerAdapter` bridges existing audiobook player state.

## 5. Data + State Contracts

1. study basket should use existing backend/store contracts; avoid introducing source-specific payload drift
2. unclear marks should preserve source provenance (`sourceType`, `contentId`, sentence identity)
3. collocation level reads/writes shared settings semantics from store
4. subtitle offset persisted by source-type scope (podcast vs audiobook) in existing settings model

## 6. Delivery Slices

### Slice A (Foundational shell)

- Convert route from redirect shell to real container with adapter selection
- Preserve backward compatibility for existing podcast/audiobook entry routes

### Slice B (Learning actions)

- Add study basket action hooks
- Add unclear mark/revisit queue in-session behavior
- Add focus replay for current sentence/segment

### Slice C (Timing and consistency)

- Add subtitle offset controls and persistence
- Align collocation level switch behavior with reading/sentence-study/podcast/audiobook contracts

### Slice D (Hardening)

- Improve background/foreground audio state restoration
- Add weak-network recovery for transcript or source bundle requests

## 7. Verification Checklist (Phase 2)

- `podcast` content opens through unified route and stays usable after app background/foreground
- `audiobook` content opens through unified route and keeps subtitle sync with offset adjustments
- study basket add/remove works for both source types
- unclear mark + revisit behavior is visible and repeatable
- focus replay works from currently active sentence
- no regression in existing `/podcast/intensive` and `/audiobook/[bookId]`

## 8. Risks

1. Audio ownership conflicts between legacy player flows and new shell
   - Mitigation: adapter owns transport API boundary; avoid dual-control state
2. Sentence identity mismatch across podcast/audiobook transcript structures
   - Mitigation: normalize sentence key strategy in adapter layer
3. Route compatibility regressions
   - Mitigation: keep legacy routes functional; unified route can fallback to legacy route during rollout

## 9. Implementation Status

### Completed in this increment

- Slice A baseline: `/player/[sourceType]/[contentId]` no longer hard-redirects; now renders an interactive unified container.
- Slice B baseline: in-session study basket add/remove, unclear mark list, and focus replay jump to native player at selected segment.
- Slice C baseline: subtitle offset controls persisted in shared settings store with source-type-specific values.
- Backward compatibility: legacy routes `/podcast/intensive` and `/audiobook/[bookId]` accept `startAt` and seek on initial load.
- Follow-up hardening: unclear queue and study basket are now content-scoped persistent state (AsyncStorage) with replay/jump/remove controls to support multi-step revisit workflow.
- Follow-up parity: collocation level control is now integrated directly in mobile unified shell and applies transcript collocation signal filtering.
- Follow-up parity: unified shell now has in-screen transport controls (play/pause/seek/progress) and supports multi-loop replay for unclear/focus segments without mandatory native-route jump.
- Follow-up observability: unified shell now emits play/pause/seek/replay-start events and participates in screen-view analytics tracking.

### Remaining for full Phase 2 closure

- Run focused hardening on background/foreground transport ownership and audio interruption recovery.
- Add finer-grained replay diagnostics (loop completion/failure reasons) for long-session observability.
- Verify cross-content audio URL fallback behavior for remote/offline variants.
