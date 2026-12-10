import { expect, it, vi } from "vitest";
import { podcastApi, type PodcastEpisode } from "@lumoralingo/api";
import { navigationContinueResource } from "../../clientCache/resources/navigation";
import { podcastRecentResource } from "../../clientCache/resources/podcastRecent";
import { ClientReadCache } from "../../clientCache/clientReadCache";
import { createCacheScope } from "../../clientCache/identity";
import { createMemoryCacheStorage } from "../../clientCache/memoryStorage";
import { bindLocalDataRuntime } from "../runtime";
import { snapshotLocalResource } from "../snapshot";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import {
  captureIosPodcastPositionWriter,
  getIosPodcastResumeEpisode,
  readIosPodcastDownloadResumeEpisode,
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
    const save = captureIosPodcastPositionWriter(42, async () => "device-a")!;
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
    const save = captureIosPodcastPositionWriter(42, async () => "device-a")!;
    await save(31, 90, 1, "pause");
    clock.mockReturnValue(observedAt + 500);
    await save(9, 90, 1, "seek");
    expect(sync).not.toHaveBeenCalled();
    const episode = { id: 42, position_seconds: 31 } as PodcastEpisode;
    const download = { ...episode, is_finished: true };
    const getEpisode = vi
      .spyOn(podcastApi, "getEpisode")
      .mockResolvedValue(episode);
    await expect(
      readIosPodcastDownloadResumeEpisode(download, scope),
    ).resolves.toMatchObject({
      position_seconds: 9,
      duration_seconds: 90,
      is_finished: true,
    });
    expect(getEpisode).not.toHaveBeenCalled();
    const server = {
      exists: true,
      is_finished: true,
      duration_seconds: 90,
      progress_version: 2,
      server_timestamp: observedAt + 1200,
      position_seconds: 31,
      last_synced_at: new Date(observedAt).toISOString(),
    };
    const preflight = vi
      .spyOn(podcastApi, "getPositionPreflight")
      .mockResolvedValue(server);
    await expect(getIosPodcastResumeEpisode(42)).resolves.toMatchObject({
      position_seconds: 9,
      is_finished: true,
    });
    preflight.mockResolvedValue({
      ...server,
      position_seconds: 2,
      last_synced_at: new Date(observedAt + 900).toISOString(),
    });
    await expect(getIosPodcastResumeEpisode(42)).resolves.toMatchObject({
      position_seconds: 2,
    });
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
    await expect(
      readIosPodcastDownloadResumeEpisode(episode, scope),
    ).resolves.toMatchObject({ position_seconds: 9 });
    getEpisode.mockResolvedValue({ ...episode, position_seconds: 2 });
    await expect(getIosPodcastResumeEpisode(42)).resolves.toMatchObject({
      position_seconds: 2,
    });
    await expect(
      readIosPodcastDownloadResumeEpisode({ ...episode, id: 43 }, scope),
    ).resolves.toBeNull();
    // Retained playback must not read or write the previous account's cursor.
    const other = createCacheScope("https://backend.test", "b");
    cache.setScope(other);
    await runtime.context();
    await expect(
      readIosPodcastDownloadResumeEpisode(episode, scope),
    ).resolves.toBeNull();
    await expect(
      readIosPodcastDownloadResumeEpisode(episode, other),
    ).resolves.toBeNull();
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
