import { describe, expect, it, vi } from "vitest";

import {
  persistPodcastPositionFromPlayer,
  resolvePodcastInitialSeekPosition,
  shouldHeartbeatPodcastSession,
} from "./usePodcastSessionLifecycle";

describe("resolvePodcastInitialSeekPosition", () => {
  it("resumes intensive playback from a mid-track position even after the episode was previously finished", () => {
    expect(
      resolvePodcastInitialSeekPosition({
        currentPosition: 312,
        duration: 900,
        isFinished: true,
      }),
    ).toBe(312);
  });

  it("does not seek when the saved position is already at the end", () => {
    expect(
      resolvePodcastInitialSeekPosition({
        currentPosition: 899.5,
        duration: 900,
        isFinished: true,
      }),
    ).toBeNull();
  });
});

describe("shouldHeartbeatPodcastSession", () => {
  it("keeps the intensive session active while the user is still interacting", () => {
    expect(
      shouldHeartbeatPodcastSession({
        isPlaying: false,
        idleUntilMs: 65_000,
        nowMs: 60_000,
        isDocumentHidden: false,
      }),
    ).toBe(true);
  });

  it("stops heartbeats once the interaction window expires or the page is hidden", () => {
    expect(
      shouldHeartbeatPodcastSession({
        isPlaying: false,
        idleUntilMs: 65_000,
        nowMs: 65_001,
        isDocumentHidden: false,
      }),
    ).toBe(false);

    expect(
      shouldHeartbeatPodcastSession({
        isPlaying: false,
        idleUntilMs: 65_000,
        nowMs: 60_000,
        isDocumentHidden: true,
      }),
    ).toBe(false);
  });
});

describe("persistPodcastPositionFromPlayer", () => {
  const savedPosition = {
    episodeId: 7,
    position: 42,
    isFinished: false,
    timestamp: 1_725_000_000,
    deviceId: "desktop-device",
    deviceType: "desktop" as const,
    playbackRate: 1.25,
  };

  const acceptedSync = async () => ({
    success: true,
    is_finished: false,
    conflict_resolved: false,
    position_seconds: 42,
    server_timestamp: 1_725_000_001_000,
  });

  it("lets Local-Only sidecar persistence own the backend write", async () => {
    const savePosition = vi.fn(async () => savedPosition);
    const syncPosition = vi.fn(acceptedSync);

    await persistPodcastPositionFromPlayer({
      episodeId: 7,
      position: 42,
      playbackRate: 1.25,
      durationSeconds: 600,
      desktopLocal: true,
      savePosition,
      syncPosition,
    });

    expect(savePosition).toHaveBeenCalledWith(7, 42, 1.25, false, {
      desktopLocal: true,
      durationSeconds: 600,
    });
    expect(syncPosition).not.toHaveBeenCalled();
  });

  it("keeps the existing IndexedDB then backend sync behavior outside Local-Only", async () => {
    const savePosition = vi.fn(async () => savedPosition);
    const syncPosition = vi.fn(acceptedSync);

    await persistPodcastPositionFromPlayer({
      episodeId: 7,
      position: 42,
      playbackRate: 1.25,
      durationSeconds: 600,
      desktopLocal: false,
      savePosition,
      syncPosition,
    });

    expect(savePosition).toHaveBeenCalledWith(7, 42, 1.25, false, {
      desktopLocal: false,
      durationSeconds: 600,
    });
    expect(syncPosition).toHaveBeenCalledWith(7, {
      position: 42,
      timestamp: 1_725_000_000,
      deviceId: "desktop-device",
      deviceType: "desktop",
      playbackRate: 1.25,
      isFinished: false,
      duration: 600,
    });
  });
});
