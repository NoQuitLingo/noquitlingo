import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";

const mocks = vi.hoisted(() => ({
  getEpisodePosition: vi.fn(),
  syncPosition: vi.fn(),
  readLocal: vi.fn(),
  saveLocal: vi.fn(),
}));

vi.mock("../api/podcast", () => ({
  getEpisodePosition: mocks.getEpisodePosition,
  syncPosition: mocks.syncPosition,
}));
vi.mock("./podcastPositionStorage", () => ({
  createPodcastPositionStorage: () => ({
    get: mocks.readLocal,
    save: mocks.saveLocal,
  }),
}));

import {
  getLatestPosition,
  savePositionLocal,
  resolveLatestPositionFromSources,
} from "./localProgress";

describe("localProgress", () => {
  it("does not start a remote position request after cancellation during local lookup", async () => {
    vi.stubGlobal("indexedDB", {});
    mocks.readLocal.mockReturnValueOnce(new Promise(() => undefined));
    const controller = new AbortController();
    const pending = getLatestPosition(7, { signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    controller.abort();
    await rejected;
    expect(mocks.getEpisodePosition).not.toHaveBeenCalled();
  });
  it("continues with server progress when the local database cannot open", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("indexedDB", {});
    mocks.readLocal.mockImplementationOnce(() => new Promise(() => {}));
    mocks.getEpisodePosition.mockResolvedValueOnce({
      position_seconds: 30,
      is_finished: false,
    });
    const pending = getLatestPosition(7);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await pending).toEqual({ position: 30, isFinished: false });
    expect(mocks.readLocal.mock.calls[0][2].aborted).toBe(true);
  });
  it("saves to the initiating scope but does not acknowledge a prior runtime after switching", async () => {
    vi.stubGlobal("indexedDB", {});
    let finish!: (value: object) => void;
    mocks.saveLocal.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = savePositionLocal(7, 12);
    await vi.waitFor(() => expect(mocks.saveLocal).toHaveBeenCalledOnce());
    const [scope, row] = mocks.saveLocal.mock.calls[0];
    expect(scope).toBe("progress-account-a");
    authService.setSessionScope("progress-account-b");
    finish(row);
    expect(await pending).toBeUndefined();
  });
  it("does not return a prior runtime's position after an A to B to A account switch", async () => {
    let finish!: (value: { position_seconds: number }) => void;
    mocks.getEpisodePosition.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = getLatestPosition(7, { desktopLocal: true });
    await vi.waitFor(() =>
      expect(mocks.getEpisodePosition).toHaveBeenCalledOnce(),
    );
    authService.setSessionScope("progress-account-b");
    authService.setSessionScope("progress-account-a");
    finish({ position_seconds: 99 });
    expect(await pending).toEqual({ position: 0, isFinished: false });
  });
  it("bounds a stalled progress response instead of blocking playback indefinitely", async () => {
    vi.useFakeTimers();
    mocks.getEpisodePosition.mockImplementationOnce(
      () => new Promise(() => {}),
    );
    const pending = getLatestPosition(7, { desktopLocal: true });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await pending).toEqual({ position: 0, isFinished: false });
  });
  it("returns the scoped cursor before a stalled server read and bounds the background request", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("indexedDB", {});
    mocks.readLocal.mockResolvedValueOnce({
      episodeId: 7,
      position: 37.5,
      isFinished: true,
    });
    mocks.getEpisodePosition.mockReturnValueOnce(new Promise(() => {}));

    const initial = await getLatestPosition(7, { playback: {} });
    expect(initial).toMatchObject({ position: 37.5, isFinished: true });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await initial.refresh).toBeNull();
    expect(mocks.readLocal).toHaveBeenCalledWith(
      "progress-account-a",
      7,
      expect.any(AbortSignal),
    );
    expect(mocks.getEpisodePosition.mock.calls[0][1].signal.aborted).toBe(true);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    authService.setSessionScope("progress-account-a");
    mocks.readLocal.mockResolvedValue(null);
    localStorage.removeItem("device_id");
  });
  afterEach(() => {
    authService.setSessionScope(null);
    vi.useRealTimers();
  });

  it("does not let untimed server progress overwrite a newer local observation", () => {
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

    expect(latest.position).toBe(6178);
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
        // Exercise a pre-migration persisted record at the storage boundary.
      } as unknown as Parameters<
        typeof resolveLatestPositionFromSources
      >[0]["local"],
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
    expect(mocks.getEpisodePosition).toHaveBeenCalledWith(7, {
      signal: expect.any(AbortSignal),
    });
  });

  it("skips IndexedDB writes and persists through sidecar in Local-Only mode", async () => {
    const openIndexedDb = vi.fn(() => {
      throw new Error(
        "IndexedDB should not be opened for desktop-local writes",
      );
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
    expect(mocks.syncPosition).toHaveBeenCalledWith(
      7,
      {
        position: 12.5,
        duration: 60,
        timestamp: expect.any(Number),
        playbackRate: 1.25,
        isFinished: false,
        deviceId: "device-local",
        deviceType: "desktop",
      },
      undefined,
    );

    await savePositionLocal(7, 13.5, 1.25, false, {
      desktopLocal: true,
      durationSeconds: 60,
      periodic: true,
    });
    expect(mocks.syncPosition).toHaveBeenLastCalledWith(
      7,
      expect.objectContaining({ position: 13.5 }),
      { periodic: true },
    );

    await savePositionLocal(7, 60, 1.25, true, {
      desktopLocal: true,
      durationSeconds: 60,
    });
    expect(mocks.syncPosition).toHaveBeenLastCalledWith(
      7,
      expect.objectContaining({ position: 60, isFinished: true }),
      { completion: true },
    );
  });
});
