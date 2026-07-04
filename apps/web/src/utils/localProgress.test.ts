import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getEpisodePosition: vi.fn(),
  syncPosition: vi.fn(),
}));

vi.mock("../api/podcast", () => ({
  getEpisodePosition: mocks.getEpisodePosition,
  syncPosition: mocks.syncPosition,
}));

import {
  getLatestPosition,
  savePositionLocal,
  resolveLatestPositionFromSources,
} from "./localProgress";

describe("localProgress", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("uses server current position over a newer local timestamp when online", () => {
    const latest = resolveLatestPositionFromSources({
      local: {
        episodeId: 1,
        position: 6178,
        isFinished: false,
        timestamp: Date.now() + 10_000,
        deviceId: "mobile-device",
        deviceType: "mobile",
        playbackRate: 1,
      },
      server: {
        position_seconds: 871,
        progress_percent: 11.9,
        is_finished: false,
      },
    });

    expect(latest.position).toBe(871);
    expect(latest.isFinished).toBe(false);
  });

  it("normalizes legacy local current_position when server progress is unavailable", () => {
    const latest = resolveLatestPositionFromSources({
      local: {
        episodeId: 1,
        current_position: 98,
        position: undefined,
        isFinished: false,
        timestamp: Date.now(),
        deviceId: "desktop-device",
        deviceType: "desktop",
        playbackRate: 1,
      } as any,
      server: null,
    });

    expect(latest.position).toBe(98);
    expect(latest.isFinished).toBe(false);
  });

  it("falls back to local progress when server progress is unavailable", () => {
    const latest = resolveLatestPositionFromSources({
      local: {
        episodeId: 1,
        position: 125,
        isFinished: true,
        timestamp: Date.now(),
        deviceId: "desktop-device",
        deviceType: "desktop",
        playbackRate: 1,
      },
      server: null,
    });

    expect(latest.position).toBe(125);
    expect(latest.isFinished).toBe(true);
  });

  it("uses sidecar progress in Local-Only mode", async () => {
    mocks.getEpisodePosition.mockResolvedValueOnce({
      exists: true,
      position_seconds: 42,
      duration_seconds: 100,
      progress_percent: 42,
      is_finished: false,
      server_timestamp: Date.now(),
    });

    const latest = await getLatestPosition(7, { desktopLocal: true });

    expect(latest.position).toBe(42);
    expect(latest.isFinished).toBe(false);
    expect(mocks.getEpisodePosition).toHaveBeenCalledWith(7);
  });

  it("skips IndexedDB writes and persists through sidecar in Local-Only mode", async () => {
    const openIndexedDb = vi.fn(() => {
      throw new Error("IndexedDB should not be opened for desktop-local writes");
    });
    vi.stubGlobal("indexedDB", { open: openIndexedDb });
    vi.stubGlobal("crypto", { randomUUID: () => "device-local" });
    mocks.syncPosition.mockResolvedValueOnce({ success: true });

    const saved = await savePositionLocal(7, 12.5, 1.25, false, {
      desktopLocal: true,
      durationSeconds: 60,
    });

    expect(openIndexedDb).not.toHaveBeenCalled();
    expect(saved).toMatchObject({
      episodeId: 7,
      position: 12.5,
      deviceId: "device-local",
      deviceType: "desktop",
      playbackRate: 1.25,
      isFinished: false,
    });
    expect(mocks.syncPosition).toHaveBeenCalledWith(7, {
      position: 12.5,
      duration: 60,
      timestamp: expect.any(Number),
      playbackRate: 1.25,
      isFinished: false,
      deviceId: "device-local",
      deviceType: "desktop",
    });
  });
});
