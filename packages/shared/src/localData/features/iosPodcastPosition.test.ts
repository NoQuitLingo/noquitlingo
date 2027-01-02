import { expect, it, vi } from "vitest";
import { podcastApi } from "@noquitlingo/api";
import { navigationContinueResource } from "../../clientCache/resources/navigation";
import { podcastRecentResource } from "../../clientCache/resources/podcastRecent";
import { ClientReadCache } from "../../clientCache/clientReadCache";
import { createCacheScope } from "../../clientCache/identity";
import { createMemoryCacheStorage } from "../../clientCache/memoryStorage";
import { bindLocalDataRuntime } from "../runtime";
import { snapshotLocalResource } from "../snapshot";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import {
  captureMobilePodcastPositionWriter,
  readMobilePodcastPosition,
  readAcknowledgedPodcastPositions,
  registerIosPodcastPositionReplay,
} from "./iosPodcastPosition";

it("syncs playing observations without eager refresh and revalidates the two resume previews on read", async () => {
  const { storage, close } = await createLocalSqliteFixture();
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://backend.test", "a"));
  const runtime = bindLocalDataRuntime(cache, async () => storage);
  try {
    await runtime.context();
    let cursor = 10;
    const continued = vi.fn(async () =>
      Response.json({
        items: [
          {
            id: "podcast:42",
            source_type: "podcast",
            content_id: "42",
            mode: "podcast_normal",
            title: "Episode",
            path: "/podcast/player",
            progress_percent: cursor,
          },
        ],
      }),
    );
    const recent = vi.fn(async () =>
      Response.json([
        {
          episode: {
            id: 42,
            title: "Episode",
            position_seconds: cursor,
            duration_seconds: 100,
          },
          feed: { id: 1, title: "Station" },
        },
      ]),
    );
    const home = snapshotLocalResource(
      "navigation",
      navigationContinueResource(continued, { locale: "ar" }),
    );
    const played = snapshotLocalResource(
      "podcast",
      podcastRecentResource(recent, "ar"),
    );
    await Promise.all([runtime.synchronize(home), runtime.synchronize(played)]);
    const sync = vi
      .spyOn(podcastApi, "syncObservedPosition")
      .mockImplementation(async (_id, position) => {
        cursor = position.position_seconds;
        return { success: true };
      });
    registerIosPodcastPositionReplay(runtime);
    const observedAt = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(observedAt);
    const save = captureMobilePodcastPositionWriter(
      42,
      "ios",
      async () => "device-a",
    )!;
    clock.mockReturnValue(observedAt + 5500);
    await save(20, 100, 1, "playing");
    await runtime.flush();
    clock.mockReturnValue(observedAt + 11000);
    await save(30, 100, 1, "playing");
    await runtime.flush();
    expect(sync).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenLastCalledWith(
      42,
      expect.objectContaining({
        position_seconds: 30,
        timestamp: observedAt + 11000,
      }),
      { signal: expect.anything(), mutationNotification: "none" },
    );
    expect(continued).toHaveBeenCalledTimes(1);
    expect(recent).toHaveBeenCalledTimes(1);

    // As on focus, use ordinary revalidation, not an explicit denial Retry.
    await Promise.all([runtime.synchronize(home), runtime.synchronize(played)]);
    const context = await runtime.context();
    expect((await home.read(context)).data?.items[0].progress_percent).toBe(30);
    expect(
      (await played.read(context)).data?.[0].episode.position_seconds,
    ).toBe(30);
    await Promise.all([runtime.synchronize(home), runtime.synchronize(played)]);
    expect(continued).toHaveBeenCalledTimes(2);
    expect(recent).toHaveBeenCalledTimes(2);

    await save(31, 100, 1, "pause");
    await runtime.flush();
    expect(sync).toHaveBeenLastCalledWith(
      42,
      expect.objectContaining({ position_seconds: 31 }),
      { signal: expect.anything() },
    );
    await save(100, 100, 1, "finish");
    await runtime.flush();
    expect(sync).toHaveBeenLastCalledWith(
      42,
      expect.objectContaining({ is_finished: true }),
      { signal: expect.anything() },
    );
  } finally {
    vi.restoreAllMocks();
    runtime.dispose();
    cache.dispose();
    close();
  }
});

it("replays an Android offline finish before a rewind, merging completion if the server has a newer cursor", async () => {
  const { storage, close } = await createLocalSqliteFixture();
  const cache = new ClientReadCache(createMemoryCacheStorage());
  const scope = createCacheScope("https://backend.test", "a");
  cache.setScope(scope);
  const runtime = bindLocalDataRuntime(cache, async () => storage);
  runtime.setAvailable(false);
  try {
    await runtime.context();
    registerIosPodcastPositionReplay(runtime);
    const observed = vi
      .spyOn(podcastApi, "syncObservedPosition")
      .mockResolvedValueOnce({
        conflict_resolved: true,
        is_finished: false,
        position_seconds: 5,
      })
      .mockResolvedValue({ success: true });
    const finish = vi
      .spyOn(podcastApi, "syncCompletionPosition")
      .mockResolvedValue({
        success: true,
        outcome: "applied",
        applied: true,
        equivalent: false,
        conflict: false,
        state: {
          exists: true,
          is_finished: true,
          position_seconds: 5,
          duration_seconds: 30,
          server_timestamp: 1800000000000,
          progress_version: 2,
        },
      });
    const save = captureMobilePodcastPositionWriter(
      42,
      "android",
      async () => "device-b",
    )!;
    const clock = vi.spyOn(Date, "now").mockReturnValue(1800000000000);
    await save(30, 30, 1.5, "finish");
    clock.mockReturnValue(1800000012000);
    await save(8, 30, 1, "pause");
    expect(await readAcknowledgedPodcastPositions([42], scope)).toEqual(
      new Map(),
    );
    expect(observed).not.toHaveBeenCalled();
    runtime.setAvailable(true);
    await runtime.flush();
    expect(finish).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        device_type: "android",
        playback_rate: 1.5,
        duration_seconds: 30,
        position_seconds: 5,
        timestamp: 1800000000000,
      }),
      { signal: expect.anything() },
    );
    expect(observed).toHaveBeenLastCalledWith(
      42,
      expect.objectContaining({ position_seconds: 8, is_finished: false }),
      expect.anything(),
    );
    expect(await readAcknowledgedPodcastPositions([42, 43], scope)).toEqual(
      new Map([[42, 8]]),
    );
    expect(await readAcknowledgedPodcastPositions([42], "other")).toEqual(
      new Map(),
    );
    expect(await storage.operations(scope, 10)).toEqual([]);
  } finally {
    vi.restoreAllMocks();
    runtime.dispose();
    cache.dispose();
    close();
  }
});

it("retains an offline rewind before and after replay without overriding fresher server progress", async () => {
  const { storage, close } = await createLocalSqliteFixture();
  const cache = new ClientReadCache(createMemoryCacheStorage());
  const scope = createCacheScope("https://backend.test", "a");
  cache.setScope(scope);
  const runtime = bindLocalDataRuntime(cache, async () => storage);
  runtime.setAvailable(false);
  try {
    await runtime.context();
    const sync = vi
      .spyOn(podcastApi, "syncObservedPosition")
      .mockResolvedValue({ success: true });
    registerIosPodcastPositionReplay(runtime);
    const observedAt = 1800000000000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(observedAt);
    const save = captureMobilePodcastPositionWriter(
      42,
      "ios",
      async () => "device-a",
    )!;
    await save(31, 90, 1, "pause");
    clock.mockReturnValue(observedAt + 500);
    await save(9, 90, 1, "seek");
    expect(sync).not.toHaveBeenCalled();
    const rewind = {
      position_seconds: 9,
      position_updated_at_ms: observedAt + 500,
      duration_seconds: 90,
      is_finished: false,
    };
    await expect(readMobilePodcastPosition(42, scope)).resolves.toEqual(rewind);
    clock.mockReturnValue(observedAt + 9000);
    runtime.setAvailable(true);
    await runtime.flush();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        position_seconds: 9,
        timestamp: observedAt + 500,
        is_finished: false,
      }),
      { signal: expect.anything() },
    );
    expect(await storage.operations(scope, 10)).toEqual([]);
    await expect(readMobilePodcastPosition(42, scope)).resolves.toEqual(rewind);
    await expect(readMobilePodcastPosition(43, scope)).resolves.toBeNull();
    // Retained playback must not read or write the previous account's cursor.
    const other = createCacheScope("https://backend.test", "b");
    cache.setScope(other);
    await runtime.context();
    await expect(readMobilePodcastPosition(42, scope)).resolves.toBeNull();
    await expect(readMobilePodcastPosition(42, other)).resolves.toBeNull();
    await save(80, 90, 1, "pause");
    expect(await storage.operations(other, 10)).toEqual([]);
    expect(sync).toHaveBeenCalledTimes(1);
  } finally {
    vi.restoreAllMocks();
    runtime.dispose();
    cache.dispose();
    close();
  }
});
