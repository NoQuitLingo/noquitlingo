import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService, podcastApi } from "@noquitlingo/api";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { synchronizePodcastFeed } from "@noquitlingo/shared/local-data";
import { createWebLocalFixture } from "../../test/localDataFixture";
import { resolvePodcastReadAction } from "./resolvePodcastReadAction";
const mocks = vi.hoisted(() => ({
  ownedFile: vi.fn(),
  desktop: vi.fn(),
  ownedCache: vi.fn(),
}));
vi.mock("../../utils/desktopAudioLibrary", () => ({
  getValidatedDesktopExportedAudioPath: mocks.ownedFile,
}));
vi.mock("../../utils/desktopBridge", () => ({
  isDesktopRuntime: mocks.desktop,
}));
vi.mock("../../utils/offline", () => ({ isEpisodeOffline: mocks.ownedCache }));
const preview = {
  id: 42,
  title: "Display only",
  audio_url: "",
  duration_seconds: 100,
  position_seconds: 90,
  progress_percent: 90,
  is_finished: true,
};
const options = () => ({
  allowDownloadedAudio: true,
  localOnly: false,
  expectedScope: "account-a",
  signal: new AbortController().signal,
});
describe("web podcast read actions", () => {
  beforeEach(() => {
    authService.setSessionScope("account-a");
    mocks.desktop.mockReturnValue(false);
    mocks.ownedFile.mockResolvedValue(null);
    mocks.ownedCache.mockResolvedValue(false);
  });
  afterEach(() => {
    authService.setSessionScope(null);
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.useRealTimers();
  });
  it.each([false, true])(
    "plays a reopened scoped publisher without a batch request (desktop: %s)",
    async (desktop) => {
      mocks.desktop.mockReturnValue(desktop);
      const scope = createCacheScope("https://api.test", "listener");
      authService.setSessionScope(scope);
      const open = () => {
        const cache = new ClientReadCache(createMemoryCacheStorage());
        cache.setScope(scope);
        return cache;
      };
      const cache = open();
      const data = await createWebLocalFixture(cache);
      const reopened = open();
      try {
        const stored = {
          ...preview,
          guid: "episode-42",
          audio_url: "https://publisher.test/show.mp3",
          position_seconds: 7,
          position_updated_at_ms: 2000,
        };
        await synchronizePodcastFeed(
          await data.runtime.context(),
          async () =>
            Response.json({
              feed: {
                id: 7,
                title: "Podcast",
                rss_url: "https://publisher.test/rss",
              },
              episodes: [stored],
              total_episodes: 1,
              is_subscribed: true,
            }),
          7,
        );
        await data.reopen(reopened, false);
        const read = vi
          .spyOn(podcastApi, "getEpisode")
          .mockRejectedValue(new Error("gateway"));
        const result = await resolvePodcastReadAction(preview, {
          ...options(),
          expectedScope: scope,
        });
        expect(result.episode).toMatchObject({
          audio_url: stored.audio_url,
          position_seconds: 7,
          position_updated_at_ms: 2000,
        });
        expect(read).not.toHaveBeenCalled();
        await expect(
          resolvePodcastReadAction(preview, {
            ...options(),
            expectedScope: scope,
            proxyPlaybackEnabled: true,
          }),
        ).rejects.toThrow("gateway");
      } finally {
        data.dispose();
        cache.dispose();
        reopened.dispose();
      }
    },
  );
  it("uses fresh business metadata and keeps resume authority outside the preview", async () => {
    const live = {
      ...preview,
      audio_url: "https://cdn.test/audio?signature=fresh",
      is_finished: false,
      position_seconds: 12,
    };
    const read = vi
      .spyOn(podcastApi, "getEpisode")
      .mockResolvedValue(live as never);
    expect(await resolvePodcastReadAction(preview, options())).toEqual({
      episode: live,
      startPosition: null,
    });
    expect(read).toHaveBeenCalledWith(42, { signal: expect.any(AbortSignal) });
  });
  it("leaves the offline cursor to the player without reviving cached progress or completion", async () => {
    mocks.ownedCache.mockResolvedValue(true);
    const read = vi.spyOn(podcastApi, "getEpisode");
    const result = await resolvePodcastReadAction(preview, options());
    expect(result.startPosition).toBeNull();
    expect(result.episode).not.toHaveProperty("is_finished");
    expect(result.episode).not.toHaveProperty("position_seconds");
    expect(result.episode).not.toHaveProperty("progress_percent");
    expect(read).not.toHaveBeenCalled();
  });
  it("uses only a validated desktop record and leaves Local-Only progress to Python", async () => {
    mocks.desktop.mockReturnValue(true);
    mocks.ownedFile.mockResolvedValue("C:/fixture-owned/42_audio.mp3");
    const result = await resolvePodcastReadAction(preview, {
      ...options(),
      localOnly: true,
    });
    expect(result.startPosition).toBe(null);
    expect(mocks.ownedCache).not.toHaveBeenCalled();
  });
  it("never uses a disposable URL to initiate a new download", async () => {
    mocks.ownedCache.mockResolvedValue(true);
    vi.spyOn(podcastApi, "getEpisode").mockRejectedValue(new Error("offline"));
    await expect(
      resolvePodcastReadAction(preview, {
        ...options(),
        allowDownloadedAudio: false,
      }),
    ).rejects.toThrow("offline");
    expect(mocks.ownedCache).not.toHaveBeenCalled();
  });
  it("rejects a late A to B to A lookup", async () => {
    let finish!: (value: never) => void;
    const read = vi.spyOn(podcastApi, "getEpisode").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = resolvePodcastReadAction(preview, options());
    const assertion = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    authService.setSessionScope("account-b");
    authService.setSessionScope("account-a");
    finish({ ...preview, audio_url: "https://cdn.test/audio" } as never);
    await assertion;
  });
  it("bounds an unavailable metadata request to fifteen seconds", async () => {
    vi.useFakeTimers();
    vi.spyOn(podcastApi, "getEpisode").mockImplementation(
      () => new Promise(() => {}),
    );
    const pending = resolvePodcastReadAction(preview, options());
    const assertion = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });
});
