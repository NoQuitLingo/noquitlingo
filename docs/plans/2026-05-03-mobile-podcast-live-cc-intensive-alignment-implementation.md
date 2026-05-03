# Mobile Podcast Live CC And Intensive Listening Alignment Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Align native mobile Podcast playback, Live CC, and Intensive Listening with the web product vocabulary and remove the old native intensive product fork.

**Architecture:** Mobile keeps normal podcast playback in `apps/mobile/app/podcast/player.tsx` and uses `/player/podcast/{episodeId}` as the canonical transcript-backed Intensive Listening route. Live CC is a normal-player state that replaces the artwork/title stage with a caption stage when a real mobile caption transport is available. All Intensive Listening entry points share one transcript-status decision path.

**Tech Stack:** Expo Router, React Native, Expo AV, TanStack Query, Zustand stores in `@lumoralingo/store`, shared API package `@lumoralingo/api`, Vitest for pure utilities, mobile style guardrail `pnpm --filter @lumoralingo/mobile run lint:styles`.

**Repo Constraints:** Do not create a git worktree for this repo. Do not use subagents unless the user explicitly asks for subagent-driven implementation. Keep user-facing terminology aligned with web: `Live CC`, `Live Captions`, `Transcript`, `Intensive Listening`, `Focus Listening`.

---

## Task 1: Lock The User-Facing Vocabulary

**Files:**

- Modify: `apps/mobile/src/features/podcast/transcriptionAction.ts`
- Modify: `apps/mobile/src/features/podcast/transcriptionAction.test.ts`
- Modify: `apps/mobile/src/components/podcast/PodcastDetailView.tsx`
- Modify: `apps/mobile/app/podcast/player.tsx`
- Modify: `apps/mobile/app/player/[sourceType]/[contentId].tsx`

**Step 1: Write failing vocabulary tests**

Update `apps/mobile/src/features/podcast/transcriptionAction.test.ts` so completed status expects the existing web-aligned action label and description policy:

```ts
expect(getPodcastTranscriptAction("completed")).toEqual({
  kind: "open",
  label: "Transcript Ready",
  description: "Open Intensive Listening",
  disabled: false,
  force: false,
});

expect(getPodcastTranscriptAction("none")).toEqual({
  kind: "start",
  label: "Generate Transcript",
  description: "Create transcript for Intensive Listening",
  disabled: false,
  force: false,
});
```

Add a regression assertion that no action description introduces `Study`:

```ts
for (const status of ["none", "completed", "failed", "pending", "processing"]) {
  expect(getPodcastTranscriptAction(status).description).not.toMatch(/study/i);
}
```

**Step 2: Run tests to verify they fail if copy is not aligned**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/podcast/transcriptionAction.test.ts`

Expected: FAIL if any copy still says `study`, `Open intensive listening` with wrong casing, or stale wording.

**Step 3: Update the vocabulary implementation**

Update `getPodcastTranscriptAction` copy to use:

| Status | Label | Description |
| --- | --- | --- |
| completed | `Transcript Ready` | `Open Intensive Listening` |
| pending/processing | `Transcribing` | `Transcription in progress` |
| failed | `Retry Transcript` | `Try transcription again` |
| none | `Generate Transcript` | `Create transcript for Intensive Listening` |

Audit the modified files for user-visible `Study`, `Prepared Transcript`, `Listen`, `Unified Player`, and `Native Intensive Player`. Do not remove internal type/route names unless a later task covers them.

**Step 4: Run tests to verify vocabulary passes**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/podcast/transcriptionAction.test.ts`

Expected: PASS.

**Step 5: Commit**

```bash
git add apps/mobile/src/features/podcast/transcriptionAction.ts apps/mobile/src/features/podcast/transcriptionAction.test.ts apps/mobile/src/components/podcast/PodcastDetailView.tsx apps/mobile/app/podcast/player.tsx apps/mobile/app/player/[sourceType]/[contentId].tsx
git commit -m "fix: align mobile podcast transcript vocabulary"
```

---

## Task 2: Share One Intensive Listening Action Path

**Files:**

- Create: `apps/mobile/src/features/podcast/usePodcastIntensiveListeningAction.ts`
- Create: `apps/mobile/src/features/podcast/usePodcastIntensiveListeningAction.test.ts` if the orchestration can be tested without React Native rendering
- Modify: `apps/mobile/app/podcast/[id].tsx`
- Modify: `apps/mobile/app/podcast/player.tsx`
- Modify: `apps/mobile/src/features/podcast/screens/PodcastHomeScreen.tsx`

**Step 1: Write the failing behavior coverage**

Add tests around the pure decision pieces if the hook itself cannot be tested easily:

```ts
expect(
  getPodcastTranscriptStartRequirement({
    action: getPodcastTranscriptAction("completed"),
    hasDownloadedAudio: false,
    hasActiveDownload: false,
  }),
).toBe("open");

expect(
  getPodcastTranscriptStartRequirement({
    action: getPodcastTranscriptAction("none"),
    hasDownloadedAudio: true,
    hasActiveDownload: false,
  }),
).toBe("upload-and-start");
```

If creating a hook test, fake dependencies for `router.push`, `downloadService.downloadEpisode`, `podcastApi.startMobileTranscriptionJob`, and active download/download maps.

Expected completed behavior:

```ts
router.push(mobileRoutes.unifiedPlayer("podcast", episode.id));
```

Expected not-completed behavior:

1. `pending`/`processing` shows `Transcription in progress`.
2. `none` with no downloaded file starts download first.
3. `none` with downloaded file uploads via `podcastApi.startMobileTranscriptionJob`.
4. `failed` retries with `force=true`.

**Step 2: Run tests to verify current duplication is not covered**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/podcast/transcriptionAction.test.ts`

Expected: PASS for existing helper tests; any new hook test should initially fail until the shared action exists.

**Step 3: Extract the shared action hook**

Create `usePodcastIntensiveListeningAction.ts` with one public hook that accepts the currently required context:

```ts
export function usePodcastIntensiveListeningAction({
  feedId,
  podcastScopeKey,
  transcriptStatusByEpisodeId,
  upsertEpisodeTranscriptStatus,
  pollTranscriptStatus,
  isStillActive,
}: UsePodcastIntensiveListeningActionOptions) {
  return {
    openIntensiveListening,
  };
}
```

The `openIntensiveListening(episode)` flow must centralize the logic now duplicated across `app/podcast/[id].tsx` and `app/podcast/player.tsx`:

1. Resolve transcript status with `resolveTranscriptStatus`.
2. Resolve action with `getPodcastTranscriptAction`.
3. If action is `open`, navigate to `mobileRoutes.unifiedPlayer("podcast", episode.id)`.
4. If action is `wait`, show a `Transcription in progress` alert.
5. Check download scope and active download state.
6. Download first when needed.
7. Start `podcastApi.startMobileTranscriptionJob` with `force: action.force`.
8. Poll canonical status when queued.
9. Navigate when status returns `completed`.

Keep download-store and active-account scope handling intact. Do not use legacy global podcast download state.

**Step 4: Replace per-surface custom implementations**

Update:

1. `apps/mobile/app/podcast/[id].tsx` to call the shared hook from episode rows.
2. `apps/mobile/app/podcast/player.tsx` to call the same shared action from the transcript button.
3. `apps/mobile/src/features/podcast/screens/PodcastHomeScreen.tsx` to call the same shared action from downloads/favorites instead of `router.push('/podcast/intensive?...')`.

**Step 5: Run tests and style checks**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/podcast/transcriptionAction.test.ts`

Run: `pnpm --filter @lumoralingo/mobile run lint:styles`

Expected: PASS.

**Step 6: Commit**

```bash
git add apps/mobile/src/features/podcast/usePodcastIntensiveListeningAction.ts apps/mobile/src/features/podcast/usePodcastIntensiveListeningAction.test.ts apps/mobile/app/podcast/[id].tsx apps/mobile/app/podcast/player.tsx apps/mobile/src/features/podcast/screens/PodcastHomeScreen.tsx
git commit -m "refactor: unify mobile intensive listening entry"
```

---

## Task 3: Remove Old Native Intensive From Product Navigation

**Files:**

- Delete or replace: `apps/mobile/app/podcast/intensive.tsx`
- Modify: `apps/mobile/src/navigation/routes.ts`
- Modify: `apps/mobile/src/features/podcast/podcastTabBorders.test.ts`
- Modify: `apps/mobile/app/player/[sourceType]/[contentId].tsx`
- Modify: `apps/mobile/src/features/player/UnifiedPlayerPanels.tsx`

**Step 1: Write failing route/reference assertions**

Add or update route tests so product code no longer exposes `mobileRoutes.podcastIntensive`.

Expected policy:

```ts
expect("podcastIntensive" in mobileRoutes).toBe(false);
```

If route object shape makes this awkward, add a grep-like unit guard in an existing lightweight test that asserts no product source imports or calls `podcastIntensive`.

**Step 2: Run tests to verify current references fail**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/podcast/podcastTabBorders.test.ts`

Expected: FAIL or require update because the old intensive file is still in the audited file list.

**Step 3: Remove visible old route usage**

Update `apps/mobile/src/navigation/routes.ts`:

1. Remove `podcastIntensive` helper.
2. Remove `/podcast/intensive` from `shouldHideGlobalPlayerBar` if the route file is deleted.

Update `apps/mobile/app/player/[sourceType]/[contentId].tsx`:

1. Remove podcast calls to `openNativePlayer`.
2. Remove bottom CTA text `Open Native Intensive Player` for podcast.
3. Keep audiobook fallback behavior only if it remains required, with audiobook-specific copy.

Update `UnifiedPlayerPanels.tsx` so podcast panels do not receive `openNativePlayer` as an escape hatch. For podcast, replay and focus behavior should happen in the Intensive Listening shell itself.

**Step 4: Delete or redirect the old file**

Preferred pre-launch implementation: delete `apps/mobile/app/podcast/intensive.tsx`.

If Expo Router requires a safety route during development, replace the file with a minimal redirect that never renders old UI:

```tsx
import { Redirect, useLocalSearchParams } from "expo-router";
import { mobileRoutes } from "../../src/navigation/routes";

export default function DeprecatedPodcastIntensiveRoute() {
  const { episodeId } = useLocalSearchParams<{ episodeId?: string }>();
  return <Redirect href={mobileRoutes.unifiedPlayer("podcast", episodeId || "")} />;
}
```

Do not keep the old header, transcript list, `TRANSCRIBE` button, or `Desktop only` copy.

**Step 5: Update tests**

Update `podcastTabBorders.test.ts` to remove `app/podcast/intensive.tsx` from strict style audit scope if the file is deleted.

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/podcast/podcastTabBorders.test.ts`

Run: `pnpm --filter @lumoralingo/mobile run lint:styles`

Expected: PASS.

**Step 6: Commit**

```bash
git add apps/mobile/app/podcast/intensive.tsx apps/mobile/src/navigation/routes.ts apps/mobile/src/features/podcast/podcastTabBorders.test.ts apps/mobile/app/player/[sourceType]/[contentId].tsx apps/mobile/src/features/player/UnifiedPlayerPanels.tsx
git commit -m "refactor: remove legacy mobile intensive route"
```

---

## Task 4: Rename The Mobile Podcast Player Surface Copy To Intensive Listening

**Files:**

- Modify: `apps/mobile/app/player/[sourceType]/[contentId].tsx`
- Modify: `apps/mobile/src/features/player/UnifiedPlayerPanels.tsx`

**Step 1: Add rendering expectations**

If there is an existing mobile route rendering test, assert podcast source shows `Intensive Listening` and not `Unified Player`:

```ts
expect(screen.getByText(/Intensive Listening/i)).toBeTruthy();
expect(screen.queryByText(/Unified Player/i)).toBeNull();
expect(screen.queryByText(/Native Intensive Player/i)).toBeNull();
```

If route rendering tests are not available, add a pure helper for subtitle labels and test it:

```ts
expect(getMobilePlayerModeLabel("podcast", false)).toBe("Intensive Listening");
expect(getMobilePlayerModeLabel("podcast", true)).toBe("Focus Listening");
expect(getMobilePlayerModeLabel("audiobook", false)).toBe("Audiobook");
```

**Step 2: Run tests to verify failure**

Run the relevant test file added in Step 1.

Expected: FAIL because current copy includes `Unified Player` / `unified intensive`.

**Step 3: Update user-facing copy**

In `apps/mobile/app/player/[sourceType]/[contentId].tsx`:

1. Header fallback for podcast should be episode title or `Intensive Listening`.
2. Mode subtitle should be `Intensive Listening` for podcast unless a Focus Listening setting is active.
3. Avoid `unified intensive` in user-visible text.
4. Keep internal route and component names as needed.

In `UnifiedPlayerPanels.tsx`:

1. Use `Focus Listening` only where referring to focus/unclear behavior.
2. Do not introduce `Study` labels.

**Step 4: Run tests and style audit**

Run: `pnpm --filter @lumoralingo/mobile test -- <new-or-existing-test-file>`

Run: `pnpm --filter @lumoralingo/mobile run lint:styles`

Expected: PASS.

**Step 5: Commit**

```bash
git add apps/mobile/app/player/[sourceType]/[contentId].tsx apps/mobile/src/features/player/UnifiedPlayerPanels.tsx <new-or-existing-test-file>
git commit -m "fix: label mobile podcast player as intensive listening"
```

---

## Task 5: Add The Normal Player Live CC Stage Contract

**Files:**

- Create: `apps/mobile/src/features/podcast/liveCaptions.ts`
- Create: `apps/mobile/src/features/podcast/liveCaptions.test.ts`
- Modify: `apps/mobile/app/podcast/player.tsx`

**Step 1: Write the pure Live CC state tests**

Create `apps/mobile/src/features/podcast/liveCaptions.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  createInitialMobileLiveCaptionState,
  reduceMobileLiveCaptionState,
} from "./liveCaptions";

describe("mobile live caption state", () => {
  it("turns the stage on when listening starts", () => {
    const state = reduceMobileLiveCaptionState(
      createInitialMobileLiveCaptionState(),
      { type: "status", status: "listening" },
    );

    expect(state.status).toBe("listening");
    expect(state.stageVisible).toBe(true);
  });

  it("keeps recent final captions separate from partial text", () => {
    const state = reduceMobileLiveCaptionState(
      reduceMobileLiveCaptionState(createInitialMobileLiveCaptionState(), {
        type: "done",
        text: "The previous sentence.",
      }),
      { type: "delta", delta: "current" },
    );

    expect(state.recentSegments).toEqual(["The previous sentence."]);
    expect(state.partialText).toBe("current");
  });

  it("shows unavailable state without enabling the stage", () => {
    const state = reduceMobileLiveCaptionState(
      createInitialMobileLiveCaptionState(),
      { type: "unavailable", message: "Live CC requires downloaded audio." },
    );

    expect(state.status).toBe("unavailable");
    expect(state.stageVisible).toBe(false);
    expect(state.error).toBe("Live CC requires downloaded audio.");
  });
});
```

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/podcast/liveCaptions.test.ts`

Expected: FAIL because `liveCaptions.ts` does not exist.

**Step 3: Implement the pure state helper**

Create `liveCaptions.ts` with state only. Do not fake a working caption transport.

```ts
export type MobileLiveCaptionStatus =
  | "idle"
  | "connecting"
  | "listening"
  | "paused"
  | "unavailable"
  | "error";

export interface MobileLiveCaptionState {
  status: MobileLiveCaptionStatus;
  stageVisible: boolean;
  partialText: string;
  recentSegments: string[];
  error?: string;
}
```

Reducer policy:

1. `connecting`, `listening`, and `paused` show the caption stage.
2. `idle`, `unavailable`, and `error` do not replace the artwork/title stage unless a user explicitly opens a diagnostic sheet later.
3. `delta` updates `partialText`.
4. `done` appends a short recent segment and clears partial text.
5. `clear` resets caption text.

**Step 4: Add the UI stage in the normal player**

In `apps/mobile/app/podcast/player.tsx`, split the main stage into:

1. `ArtworkTitleStage` for the current default content.
2. `LiveCaptionStage` for active Live CC.

When `liveCaptions.stageVisible` is true:

1. Hide or shrink the large cover.
2. Show current partial caption as the largest text.
3. Show latest completed caption as muted context.
4. Keep episode title as compact supporting text.
5. Keep playback controls below the stage.

Do not show an enabled `Live CC` button until Task 6 provides a real availability/transport strategy. If a disabled affordance is required for layout testing, label it `Live CC` and show an unavailable message from the reducer.

**Step 5: Run tests and style audit**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/podcast/liveCaptions.test.ts`

Run: `pnpm --filter @lumoralingo/mobile run lint:styles`

Expected: PASS.

**Step 6: Commit**

```bash
git add apps/mobile/src/features/podcast/liveCaptions.ts apps/mobile/src/features/podcast/liveCaptions.test.ts apps/mobile/app/podcast/player.tsx
git commit -m "feat: add mobile podcast live cc stage state"
```

---

## Task 6: Choose And Implement Mobile Live CC Audio Transport

**Files:**

- Modify or create depending on chosen strategy:
- `apps/mobile/src/features/podcast/mobileLiveCaptionController.ts`
- `apps/mobile/src/features/podcast/mobileLiveCaptionController.test.ts`
- `apps/mobile/app/podcast/player.tsx`
- Backend files if using a backend streamer: `app/api/routers/content_interfaces/*`, `app/services/transcription/*`

**Step 1: Verify native mobile audio constraints**

Before implementation, confirm whether Expo AV in this app exposes decoded PCM or an audio sample callback suitable for realtime captions.

Expected likely result: Expo AV playback state exposes position/duration/playback status, not a Web-Audio-style PCM tap.

**Step 2: Choose one transport**

Choose exactly one implementation strategy:

| Strategy | When to choose |
| --- | --- |
| Native/local file audio frame pipeline | Choose if the app can decode downloaded audio frames locally and stream PCM chunks in sync with playback. |
| Backend source streamer | Choose if backend can stream from a stable episode URL or server-accessible file while following client playback snapshots. |
| Upload/stage then stream | Choose if exact downloaded audio identity is mandatory for Live CC and upload latency is acceptable. |

Do not implement UI that claims Live CC works before this strategy is selected.

**Step 3: Write controller tests**

Controller tests must cover:

1. Start transitions to `connecting`, then `listening`.
2. Caption deltas update partial text.
3. Final caption events append recent segments.
4. Pause stops sending audio but keeps session state recoverable when supported.
5. Seek clears partial text and restarts from the new position when supported.
6. Stop closes the session and resets state.
7. Ineligible source returns `Live CC requires downloaded audio.` or an equivalent web-aligned reason.

**Step 4: Implement the selected transport**

Implementation must integrate with `apps/mobile/app/podcast/player.tsx` and the state helper from Task 5.

The normal player should show an enabled `Live CC` / `CC` control only when `canStartLiveCaptions === true`.

**Step 5: Run focused verification**

Run the new controller tests.

Run: `pnpm --filter @lumoralingo/mobile run lint:styles`

Manual verification:

1. Open normal mobile podcast player.
2. Start playback.
3. Enable `Live CC`.
4. Confirm artwork/title stage becomes the caption stage.
5. Pause, resume, seek, and stop.
6. Confirm Intensive Listening still uses transcript segments and has no Live CC control.

**Step 6: Commit**

```bash
git add apps/mobile/src/features/podcast/mobileLiveCaptionController.ts apps/mobile/src/features/podcast/mobileLiveCaptionController.test.ts apps/mobile/app/podcast/player.tsx app/api/routers/content_interfaces app/services/transcription
git commit -m "feat: enable mobile podcast live cc"
```

---

## Task 7: Update Documentation And Final Verification

**Files:**

- Modify: `docs/playbooks/podcast-system-runtime.md`
- Modify: `docs/playbooks/mobile-architecture.md`
- Optional modify: `AGENTS.md` only if the implementation changes a long-term repo memory contract

**Step 1: Update docs after code lands**

Ensure documentation states:

1. Native mobile Live CC belongs to normal podcast playback.
2. Live CC active state replaces the artwork/title stage with captions.
3. Native mobile Intensive Listening is `/player/podcast/{episodeId}`.
4. Old `/podcast/intensive` is not a product route.
5. Mobile uses web-aligned names and does not introduce `Study` / `Listen` terminology.

**Step 2: Run verification**

Run focused tests added in earlier tasks.

Run: `pnpm --filter @lumoralingo/mobile run lint:styles`

If touching shared API/backend transport, run relevant backend tests such as:

`uv run pytest tests/test_podcast_transcription_routes_unit.py -v`

**Step 3: Manual acceptance checklist**

Verify:

1. Mobile normal player default state still shows artwork/title.
2. Mobile normal player Live CC state replaces artwork/title with realtime captions.
3. Feed detail, player, downloads, and favorites all open Intensive Listening through the same transcript status flow.
4. No visible UI says `Open Native Intensive Player`.
5. No mobile podcast UI says `Desktop only` for transcription.
6. Podcast Intensive Listening user-visible label is aligned with web.
7. Focus Listening remains an internal intensive mode, not a separate entry point.

**Step 4: Commit**

```bash
git add docs/playbooks/podcast-system-runtime.md docs/playbooks/mobile-architecture.md AGENTS.md
git commit -m "docs: record mobile podcast live cc contract"
```
