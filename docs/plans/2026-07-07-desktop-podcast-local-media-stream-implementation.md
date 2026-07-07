# Desktop Podcast Local Media Stream Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Stream desktop-downloaded podcast audio into the intensive player without whole-file IPC/base64 transfer.

**Architecture:** Electron main registers a privileged `lumoralingo-media://` protocol and exposes a trusted IPC method that mints tokenized local media URLs for validated audio files. The web podcast audio resolver prefers that stream URL and only uses the old blob/base64 path as a fallback.

**Tech Stack:** Electron 39, TypeScript, Vite/Vitest, Node file streams, Chromium media `Range` requests.

---

### Task 1: Web Resolver Test

**Files:**

- Modify: `apps/web/src/views/player/podcastAudioSource.test.ts`
- Modify: `apps/web/src/views/player/podcastAudioSource.ts`
- Modify: `apps/web/src/utils/desktopBridge.ts`

**Steps:**

1. Add a failing test proving `resolvePodcastAudioSource` uses `createDesktopLocalMediaUrl` and does not call `readDesktopBinaryFile` when the stream URL is available.
2. Run `pnpm --filter @lumoralingo/web test -- src/views/player/podcastAudioSource.test.ts` and verify the test fails because the method does not exist or is not used.
3. Add the web bridge wrapper and resolver call.
4. Re-run the test and verify it passes.

### Task 2: Desktop IPC And Protocol

**Files:**

- Modify: `apps/desktop/src/shared/ipc.ts`
- Modify: `apps/desktop/src/preload/index.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/main/fileSystemIpc.ts`
- Create: `apps/desktop/src/main/localMediaProtocol.ts`

**Steps:**

1. Add a failing desktop static/smoke test for a local media protocol module with tokenized URL creation and `Range` handling markers.
2. Run the test and verify it fails.
3. Add `createLocalMediaUrl` to the shared/preload IPC contract.
4. Register the `lumoralingo-media` protocol scheme before app ready and its handler after app ready.
5. Implement tokenized URL creation, path/audio validation, MIME detection, and Range response handling.
6. Re-run desktop typecheck/smoke test pieces and web resolver tests.

### Task 3: Verification

**Commands:**

- `pnpm --filter @lumoralingo/web test -- src/views/player/podcastAudioSource.test.ts`
- `pnpm --filter @lumoralingo/desktop typecheck`
- `node apps/desktop/scripts/local-media-protocol.test.mjs`

**Expected:** all targeted checks pass without warnings relevant to this change.
