# React Native 0.83 Mobile Opportunities Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Turn the React Native 0.83 and Expo SDK 55 upgrade into concrete mobile improvements for performance diagnosis, reading smoothness, media playback, and image loading.

**Architecture:** Start with low-risk observability because RN 0.83 exposes stable Web Performance APIs and stronger DevTools panels. Then pilot React 19.2 APIs and Expo SDK 55 module capabilities in isolated mobile surfaces before migrating broader production paths.

**Tech Stack:** Expo SDK 55, React Native 0.83.6, React 19.2, TypeScript, Expo Router, `expo-audio`, `expo-image`, React Native DevTools Performance and Network panels, existing Vitest/RNTL mobile tests.

---

## Current Dependency Baseline

The current mobile dependency state already includes the RN 0.83 feature set.

- `apps/mobile/package.json`: `expo ~55.0.23`, `react-native 0.83.6`, `react 19.2.0`, `expo-audio ~55.0.14`, `expo-image ~55.0.10`, `react-native-reanimated ~4.2.1`, `react-native-worklets 0.7.4`
- Root `package.json`: `react 19.2.0`, `react-dom 19.2.0`, but `@types/react` is still overridden to `19.1.0`
- `apps/mobile/app.json`: uses CNG-style Expo config with `expo-router`, custom audio playback plugin, `expo-audio`, `expo-image`, and `expo-sharing`
- `pnpm-lock.yaml`: `react-server-dom-webpack` only appears as optional Expo peer metadata, not as an app dependency

## Opportunity Ranking

### Recommended Now

- RN DevTools Performance and Network panels: best immediate value for Reading, Podcast, Voice, and Home startup diagnosis.
- Stable Web Performance APIs: use `performance.mark`, `performance.measure`, and optional `PerformanceObserver` for mobile runtime metrics.
- React 19.2 `useEffectEvent`: reduce stale closure and ref-bridge code in subscriptions, timers, and event callbacks.
- Expo SDK 55 `expo-audio`: evaluate native preloading, playlists, lock-screen controls, and background audio/recording improvements.
- `expo-image`: migrate authenticated and cache-sensitive images away from React Native `Image` where practical.

### Pilot Only

- React `<Activity>`: useful for UI panels that should preserve state while hidden, but do not use for audio, WebSocket, or effects that must keep running.
- Expo Router native improvements: NativeTabs, toolbar, SplitView, and native transition polish should be evaluated route-by-route instead of as a broad rewrite.
- `expo-sharing` inbound sharing: promising for RSS/EPUB/audio import, but it is a product feature and should get a separate design.

### Defer

- RN `IntersectionObserver`: still Canary in RN 0.83, so do not replace Reading viewability/layout logic with it yet.
- Hermes V1: Expo SDK 55 supports opt-in, but it requires building RN from source and is not recommended for Android monorepos yet.
- `RCT_REMOVE_LEGACY_ARCH`: not relevant for current CNG workflow unless native iOS project ownership changes.

## Non-Goals

- Do not upgrade beyond SDK 55 in this plan.
- Do not enable Hermes V1 in this plan.
- Do not replace Reading virtualization with `IntersectionObserver`.
- Do not migrate all mobile UI to NativeTabs, Expo UI, or native toolbar APIs.
- Do not add inbound sharing/import product flows without a separate content-ingestion design.

---

### Task 1: Confirm Upgrade Baseline And Guardrails

**Files:**
- Inspect: `apps/mobile/package.json`
- Inspect: `package.json`
- Inspect: `apps/mobile/app.json`
- Inspect: `pnpm-lock.yaml`
- Modify if needed: `docs/plans/2026-05-11-react-native-083-mobile-opportunities.md`

**Step 1: Verify dependency versions**

Run:

`pnpm --filter @lumoralingo/mobile exec expo --version`

Expected: Expo CLI resolves without dependency errors.

Run:

`pnpm --filter @lumoralingo/mobile exec expo-doctor`

Expected: no critical SDK 55 dependency mismatch. If duplicate native module warnings appear, resolve before implementing runtime features.

**Step 2: Check React Server Components vulnerability exposure**

Run:

`pnpm why react-server-dom-webpack`

Expected: no direct application dependency. Optional peer references from Expo packages are acceptable.

**Step 3: Fix React type skew before using React 19.2 APIs**

If implementation uses `Activity` or `useEffectEvent`, modify root `package.json`:

```json
"@types/react": "19.2.0"
```

Then run:

`pnpm install`

Expected: lockfile updates cleanly.

**Step 4: Run baseline verification**

Run:

`pnpm --filter @lumoralingo/mobile typecheck`

Expected: pass.

Run:

`pnpm --filter @lumoralingo/mobile test`

Expected: pass.

**Step 5: Commit**

Commit message:

`chore: align mobile rn 083 baseline`

---

### Task 2: Add Mobile Performance Mark Helpers

**Files:**
- Create: `apps/mobile/src/utils/mobilePerformanceMarks.ts`
- Test: `apps/mobile/src/utils/mobilePerformanceMarks.test.ts`
- Modify: `apps/mobile/src/test/reactNativeTestingMocks.ts` if test environment needs a safe `performance` mock

**Step 1: Write failing tests**

Add tests proving:

- `markMobilePerformance("reading:scroll:start")` calls `performance.mark` when available.
- `measureMobilePerformance("reading:scroll", "reading:scroll:start", "reading:scroll:end")` calls `performance.measure` when available.
- Helpers no-op safely when `performance.mark` or `performance.measure` is unavailable.

Example assertions:

```ts
expect(markSpy).toHaveBeenCalledWith("reading:scroll:start");
expect(measureSpy).toHaveBeenCalledWith(
  "reading:scroll",
  "reading:scroll:start",
  "reading:scroll:end",
);
```

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/utils/mobilePerformanceMarks.test.ts`

Expected: fail because helper file does not exist.

**Step 3: Implement minimal helpers**

Implement pure wrappers:

```ts
export function markMobilePerformance(name: string): void {
  if (typeof performance?.mark !== "function") return;
  performance.mark(name);
}

export function measureMobilePerformance(
  name: string,
  startMark: string,
  endMark: string,
): void {
  if (typeof performance?.measure !== "function") return;
  try {
    performance.measure(name, startMark, endMark);
  } catch {
    // Marks are best-effort diagnostic data.
  }
}
```

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/utils/mobilePerformanceMarks.test.ts`

Expected: pass.

**Step 5: Commit**

Commit message:

`feat: add mobile performance mark helpers`

---

### Task 3: Instrument Mobile Reading Benchmark And Renderer Events

**Files:**
- Modify: `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkScreen.tsx`
- Modify: `apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx`
- Modify: `apps/mobile/src/features/reading/native/NativePinnedReadingRenderer.tsx`
- Test: `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx`
- Test: `apps/mobile/src/features/reading/native/NativeReadingRenderer.test.tsx`

**Step 1: Write failing tests**

Add focused tests proving:

- Benchmark run start/end emits performance marks.
- Scroll activity start/end emits marks and a measure.
- Lookup tap start/end emits marks and a measure.

Use a mocked `mobilePerformanceMarks` module so tests assert calls without requiring RN DevTools.

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx src/features/reading/native/NativeReadingRenderer.test.tsx`

Expected: fail because instrumentation calls are missing.

**Step 3: Add minimal instrumentation**

Use stable labels:

- `reading:benchmark:run:start`
- `reading:benchmark:run:end`
- `reading:scroll:start`
- `reading:scroll:end`
- `reading:lookup:start`
- `reading:lookup:end`

Measure names:

- `reading:benchmark:run`
- `reading:scroll:active`
- `reading:lookup:latency`

Keep existing benchmark event logging unchanged so `apps/mobile/scripts/reading-benchmark-logcat.mjs` remains compatible.

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx src/features/reading/native/NativeReadingRenderer.test.tsx`

Expected: pass.

**Step 5: Manual DevTools validation**

Run:

`pnpm --filter @lumoralingo/mobile start`

Open React Native DevTools Performance panel, run the mobile reading benchmark, and confirm custom User Timing entries appear in the timeline.

**Step 6: Commit**

Commit message:

`feat: instrument mobile reading performance marks`

---

### Task 4: Add Optional Runtime Performance Observer Sampling

**Files:**
- Create: `apps/mobile/src/utils/mobilePerformanceObserver.ts`
- Test: `apps/mobile/src/utils/mobilePerformanceObserver.test.ts`
- Modify: `apps/mobile/src/utils/analyticsTracker.ts`
- Modify: `apps/mobile/app/_layout.tsx` if initialization must happen at app startup

**Step 1: Write failing tests**

Add tests proving:

- Observer does nothing when `PerformanceObserver` is unavailable.
- Observer subscribes to `longtask` and `event` entry types when supported.
- Observer reports sampled events through existing `trackEvent` with module `performance`.
- Observer cleanup disconnects exactly once.

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/utils/mobilePerformanceObserver.test.ts src/utils/analyticsTracker.ts`

Expected: fail because observer module does not exist.

**Step 3: Implement opt-in observer**

Implementation rules:

- Keep sampling disabled in tests unless explicitly initialized.
- Cap event volume with a simple per-session counter.
- Include `entryType`, `name`, `duration`, and `startTime` in attributes.
- Do not block rendering or throw if the API shape differs by platform.

Event shape:

```ts
trackEvent({
  event_name: "mobile_performance_entry",
  module: "performance",
  action: "observe_entry",
  source_type: "mobile_runtime",
  duration_ms: Math.round(entry.duration),
  attributes: {
    entryType: entry.entryType,
    name: entry.name,
    startTime: entry.startTime,
  },
});
```

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/utils/mobilePerformanceObserver.test.ts src/utils/analyticsTracker.ts`

Expected: pass.

**Step 5: Run broader verification**

Run:

`pnpm --filter @lumoralingo/mobile test`

Expected: pass.

**Step 6: Commit**

Commit message:

`feat: sample mobile performance entries`

---

### Task 5: Pilot `useEffectEvent` In Subscription-Heavy Code

**Files:**
- Modify: `package.json`
- Modify: `pnpm-lock.yaml`
- Modify: `apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx`
- Modify: `apps/mobile/src/features/voice/screens/VoiceScreen.tsx`
- Modify if needed: `packages/shared/src/hooks/useReadingTracker.ts`
- Test: existing focused tests for modified files

**Step 1: Align React types**

Change root `package.json` override:

```json
"@types/react": "19.2.0"
```

Run:

`pnpm install`

Expected: lockfile updates.

**Step 2: Write or update tests before refactor**

For `VoiceScreen`, add or update behavior tests proving:

- Transcript events still append messages.
- Status events still update UI.
- Unmount still disconnects the voice client.

For `NativeReadingRenderer`, keep tests around scroll activity and benchmark callbacks green.

**Step 3: Run tests before implementation**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/voice src/features/reading/native/NativeReadingRenderer.test.tsx`

Expected: pass before the refactor.

**Step 4: Refactor one surface at a time**

Use `useEffectEvent` to replace manual callback refs where the effect subscription should stay stable but the callback needs latest state.

Do this first in `NativeReadingRenderer.tsx`:

```ts
const emitBenchmarkEvent = useEffectEvent((event: NativeReadingBenchmarkEvent) => {
  onBenchmarkEvent?.(event);
});
```

Then remove now-unneeded ref sync effects only if tests stay green.

**Step 5: Run focused tests after each file**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeReadingRenderer.test.tsx`

Expected: pass.

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/voice`

Expected: pass.

**Step 6: Run typecheck**

Run:

`pnpm --filter @lumoralingo/mobile typecheck`

Expected: pass.

**Step 7: Commit**

Commit message:

`refactor: adopt useEffectEvent in mobile subscriptions`

---

### Task 6: Evaluate React `<Activity>` For Hidden UI State Preservation

**Files:**
- Modify: `apps/mobile/src/features/nav/screens/NavScreen.tsx`
- Modify if needed: `apps/mobile/src/features/nav/nav-entry.behavior.test.tsx`
- Modify if chosen instead: `apps/mobile/src/features/player/UnifiedPlayerPanels.tsx`
- Test: existing focused tests for chosen surface

**Step 1: Choose a safe pilot surface**

Preferred pilot: `NavScreen` dashboard subviews, because hidden collection/source/discover panels can preserve state without background effects.

Do not use `<Activity>` for:

- active audio playback
- voice WebSocket sessions
- timers that must keep running while hidden
- analytics flush lifecycle

**Step 2: Write failing behavior test**

Add or update a test proving state is preserved when switching away and back:

```ts
expect(screen.getByText("Collections")).toBeTruthy();
fireEvent.press(screen.getByText("Podcast"));
fireEvent.press(screen.getByText("Back"));
fireEvent.press(screen.getByText("Podcast"));
expect(screen.getByText("Podcast")).toBeTruthy();
```

Adjust exact labels to current `NavScreen` text.

**Step 3: Run test and verify red if current behavior loses state**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/nav/nav-entry.behavior.test.tsx`

Expected: fail only for the new state-preservation assertion.

**Step 4: Implement `<Activity>` pilot**

Import `Activity` from React after type alignment from Task 5.

Use:

```tsx
<Activity mode={view === "home" ? "visible" : "hidden"}>
  <HomePanel />
</Activity>
```

Keep the pilot narrow. Do not split `NavScreen` into many new components unless needed by tests or readability.

**Step 5: Run focused tests and typecheck**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/nav/nav-entry.behavior.test.tsx`

Expected: pass.

Run:

`pnpm --filter @lumoralingo/mobile typecheck`

Expected: pass.

**Step 6: Manual validation**

Open mobile Home, switch between dashboard views, and confirm no visible remount flicker or stale data issue.

**Step 7: Commit**

Commit message:

`feat: preserve mobile nav panels with activity`

---

### Task 7: Use Expo Audio Preloading For Podcast And Audiobook Playback

**Files:**
- Inspect: `apps/mobile/src/features/player/useInlineExpoAudioPlayer.ts`
- Inspect: `apps/mobile/src/services/AudioService.ts`
- Inspect: `apps/mobile/app/podcast/player.tsx`
- Inspect: `apps/mobile/app/audiobook/[bookId].tsx`
- Test: `apps/mobile/src/features/player/useInlineExpoAudioPlayer.test.ts` if present, or create focused tests near the hook/service

**Step 1: Confirm current `expo-audio` API usage**

Read SDK 55 `expo-audio` docs for the exact preloading and playlist API signatures before changing code.

**Step 2: Write failing tests for preload lifecycle**

Add tests proving:

- Current track loads normally.
- Next track or next segment preload starts after current metadata is known.
- Preloaded resource is released on source change or unmount.
- Failed preload does not break current playback.

**Step 3: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/player src/services/AudioService.test.ts`

Expected: fail for missing preload behavior.

**Step 4: Implement minimal preloading**

Prefer one narrow surface first:

- Podcast normal playback if queue context exposes next episode URL.
- Audiobook next track if chapter/track metadata is available.

Keep existing Media3 Android Live CC tap behavior unchanged.

**Step 5: Run focused tests and manual playback**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/player src/services/AudioService.test.ts`

Expected: pass.

Manual validation:

- Start podcast playback.
- Seek near episode end or switch to next episode.
- Confirm no regression in background audio and notification controls.

**Step 6: Commit**

Commit message:

`feat: preload mobile audio transitions`

---

### Task 8: Migrate Cache-Sensitive Images To `expo-image`

**Files:**
- Modify: `apps/mobile/src/features/podcast/PodcastCards.tsx`
- Modify: `apps/mobile/src/features/sources/screens/DiscoverSourceCard.tsx`
- Modify: `apps/mobile/src/features/reading/native/NativeImageBlock.tsx`
- Modify: `apps/mobile/src/components/DictionaryGeneratedImage.tsx`
- Test: existing component tests or add focused tests where image source construction is complex

**Step 1: Write or update tests**

Add tests for each migrated component proving:

- Existing URI source is passed through.
- Fallback image behavior remains unchanged.
- Authenticated/protected source objects remain valid.
- Accessibility labels and sizing remain stable.

**Step 2: Run focused tests and verify current baseline**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/podcast src/features/sources src/features/reading/native src/components`

Expected: pass before migration or fail only where tests are newly added for the missing migration behavior.

**Step 3: Migrate one image cluster at a time**

Use:

```ts
import { Image } from "expo-image";
```

Preserve `className`, `style`, `contentFit="cover"`, and fallback behavior. Do not migrate comic screens because they already use `expo-image`.

**Step 4: Run tests after each cluster**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run <focused-test-file>`

Expected: pass.

**Step 5: Manual validation**

Check:

- Podcast library and discovery cards.
- Sources shelf and discover cards.
- EPUB image-heavy pages.
- Dictionary generated image preview.

Expected: images load, cache, and fallback correctly. On Android, authenticated image requests should benefit from SDK 55 cookie support where applicable.

**Step 6: Commit**

Commit message:

`feat: use expo image for mobile media surfaces`

---

### Task 9: Document Deferred RN 0.83 Experiments

**Files:**
- Modify: `docs/playbooks/mobile-architecture.md`
- Modify: `AGENTS.md` only if a durable repo-wide rule is added
- Modify: `docs/plans/2026-05-11-react-native-083-mobile-opportunities.md`

**Step 1: Add durable notes only after implementation evidence**

Do not update `AGENTS.md` for temporary exploration. Only add stable guidance after at least one implemented task proves the pattern.

Candidate durable notes:

- Prefer RN Performance API marks for mobile performance investigations.
- Use `useEffectEvent` for stable mobile subscriptions that need latest state.
- Keep `IntersectionObserver` deferred until RN support is stable.
- Do not enable Hermes V1 in this monorepo until Expo/RN guidance changes.

**Step 2: Run docs check if available**

Run:

`pnpm --filter @lumoralingo/mobile lint`

Expected: pass. This catches route/style guardrails even though docs are not linted.

**Step 3: Commit**

Commit message:

`docs: record rn 083 mobile guidance`

---

### Task 10: Final Verification

**Files:**
- Verify: all modified mobile files
- Verify: `docs/plans/2026-05-11-react-native-083-mobile-opportunities.md`

**Step 1: Run mobile fast gate**

Run:

`pnpm --filter @lumoralingo/mobile test`

Expected: pass.

Run:

`pnpm --filter @lumoralingo/mobile typecheck`

Expected: pass.

Run:

`pnpm --filter @lumoralingo/mobile lint`

Expected: pass.

**Step 2: Run full frontend/mobile CI gate if changes touch shared packages**

Run:

`pnpm test:ci`

Expected: pass.

**Step 3: Manual smoke test on device or emulator**

Validate:

- Mobile Home loads and navigation works.
- Reading opens, scrolls, and lookup sheet works.
- Podcast playback starts, pauses, resumes, and background controls still work.
- Audiobook playback still works.
- Voice screen can connect and disconnect without stale transcript/status behavior.

**Step 4: Capture DevTools evidence for performance tasks**

Record a React Native DevTools Performance trace and confirm:

- User Timing marks appear.
- Network panel shows fetch/XHR/Image requests where supported.
- No obvious long-task regression appears during Reading scroll or lookup.

**Step 5: Commit final docs or verification updates**

Commit message:

`test: verify rn 083 mobile improvements`


## Recommended Execution Order

1. Task 1, because type and dependency skew should be resolved before using React 19.2 APIs.
2. Task 2 and Task 3, because observability gives immediate value and informs later performance work.
3. Task 4, if production runtime performance sampling is desired beyond local DevTools traces.
4. Task 5, because it is a targeted React 19.2 cleanup with clear tests.
5. Task 8, because `expo-image` migration is visible and low risk when done component-by-component.
6. Task 7, because audio preloading is valuable but needs manual playback validation.
7. Task 6, because `<Activity>` has semantic risks and should remain a narrow pilot.
8. Task 9 and Task 10, after implementation evidence exists.

## Acceptance Criteria

- Mobile typecheck, tests, and style/route lint pass.
- React 19.2 API usage is type-safe with `@types/react` aligned.
- Reading benchmark and selected production interactions expose useful User Timing entries in RN DevTools.
- Runtime performance sampling is capped and cannot break app startup.
- `useEffectEvent` refactors do not change behavior in Voice, Reading, or shared tracker flows.
- Audio preloading improves transition behavior without regressing background playback or Android Media3 Live CC tap behavior.
- `expo-image` migrations preserve authenticated image handling, fallback behavior, and visual layout.

## Risk Register

- `@types/react` type alignment can expose unrelated React 19 type errors. Mitigation: land it as its own small commit with typecheck before feature work.
- `PerformanceObserver` support may differ across platforms. Mitigation: feature-detect everything and keep sampling best-effort.
- `<Activity>` hides children and unmounts effects in hidden mode. Mitigation: only use it for passive UI panels, never active media or network sessions.
- `expo-audio` preloading can conflict with existing Media3 Android Live CC behavior. Mitigation: keep preload outside the Media3 tap path and test Android playback manually.
- `expo-image` source object semantics differ from React Native `Image`. Mitigation: migrate one cluster at a time and preserve existing source-builder helpers.

## References

- React Native 0.83 release notes: `https://reactnative.dev/blog/2025/12/10/react-native-0.83`
- Expo SDK 55 release notes: `https://expo.dev/changelog/sdk-55`
- Mobile architecture guide: `docs/playbooks/mobile-architecture.md`
- Frontend/mobile testing guide: `docs/playbooks/frontend-mobile-testing.md`
- Mobile React profiler guide: `docs/playbooks/mobile-react-profiler.md`
