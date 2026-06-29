# Podcast Proxy Initial Playback Fallback Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Prevent mobile Podcast Proxy playback from spinning forever when the proxy or upstream CDN stalls before audio starts.

**Architecture:** Keep Podcast Proxy as the preferred URI when the setting is enabled, but add a client-side initial playback probe in `AudioService`. If native playback does not confirm audio within a hard timeout and the current URI is the backend proxy, rebuild the same episode once with the original `episode.audio_url`; if playback still does not confirm, clear loading state instead of leaving the player spinning.

**Tech Stack:** Expo React Native, `expo-audio`, Android Media3 bridge, Zustand podcast store, Vitest.

---

### Task 1: Regression Tests

**Files:**
- Modify: `apps/mobile/src/services/AudioService.test.ts`

**Steps:**
1. Add a test that starts proxy playback, emits a native buffering status that never confirms playback, advances timers past the hard timeout, and expects a second player start with the original direct `audio_url`.
2. Add a test that starts direct playback, leaves native status buffering past the hard timeout, and expects `isBuffering=false`, `isPlaying=false`, and `pendingInitialPlayback=false`.
3. Run the focused tests and verify they fail before implementation.

### Task 2: Initial Playback Probe

**Files:**
- Modify: `apps/mobile/src/services/AudioService.ts`

**Steps:**
1. Add an initial playback probe owned by the active `playerGeneration` and current episode.
2. Start the probe after a native backend successfully starts initial playback.
3. Clear the probe when playback confirms through `playing && !isBuffering`, `didJustFinish`, `pause`, `unload`, or generation change.
4. On hard timeout, if the active URI is a proxy URI and the episode has an original remote `audio_url`, unload and replay the same episode once with direct playback bypassing the proxy.
5. On hard timeout for direct playback, clear loading state so the UI stops spinning.

### Task 3: Verification

**Files:**
- Test: `apps/mobile/src/services/AudioService.test.ts`

**Steps:**
1. Run the focused `AudioService` tests and confirm they pass.
2. Run the relevant mobile test command for the touched package if feasible.
3. Do not commit unless explicitly requested.
