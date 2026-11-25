import { expect, it, vi } from "vitest";
import { podcastApi, type PodcastEpisode } from "@lumoralingo/api";
import { ClientReadCache } from "../../clientCache/clientReadCache";
import { createCacheScope } from "../../clientCache/identity";
import { createMemoryCacheStorage } from "../../clientCache/memoryStorage";
import { bindLocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import {
  captureIosPodcastPositionWriter,
  getIosPodcastResumeEpisode,
  registerIosPodcastPositionReplay,
} from "./iosPodcastPosition";

it("journals a paused rewind offline, arbitrates a newer server action, and replays the original observation", async () => {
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
    vi.spyOn(podcastApi, "getEpisode").mockResolvedValue(episode);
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
    // A retained player cannot start saving under a new account after a switch.
    const other = createCacheScope("https://backend.test", "b");
    cache.setScope(other);
    await runtime.context();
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
