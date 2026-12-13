import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PodcastEpisode } from "@lumoralingo/api";

// Transform the shared package during collection; each case still resets its
// module registry to exercise fresh stores before the real adapter is installed.
import "@lumoralingo/store";

const episode: PodcastEpisode = {
  id: 42,
  guid: "zustand-persistence-fixture",
  title: "Saved episode",
  audio_url: "https://example.com/fixture.mp3",
  duration_seconds: 120,
  transcript_status: "none",
  position_seconds: 0,
  is_finished: false,
};

function createStorage(
  initial: Record<string, string> = {},
  asyncReads = false,
) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: vi.fn((key: string) => {
      const value = values.get(key) ?? null;
      return asyncReads ? Promise.resolve(value) : value;
    }),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      values.delete(key);
    }),
  };
}

type Stores = typeof import("@lumoralingo/store");

async function waitForHydration(stores: Stores) {
  const { useDownloadStore, waitForSettingsStoreHydration } = stores;
  await Promise.all([
    waitForSettingsStoreHydration(),
    useDownloadStore.persist.hasHydrated()
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          const unsubscribe = useDownloadStore.persist.onFinishHydration(() => {
            unsubscribe();
            resolve();
          });
        }),
  ]);
}

beforeEach(() => {
  vi.resetModules();
  // Model native bootstrap: stores can load before the storage adapter exists.
  vi.stubGlobal("localStorage", undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Zustand persisted-store upgrade compatibility", () => {
  it.each([false, true])(
    "waits for the real adapter and restores v4 snapshots without initial writes (async reads: %s)",
    async (asyncReads) => {
      const storage = createStorage(
        {
          "lumoralingo-settings": JSON.stringify({
            version: 1,
            state: {
              theme: "dark",
              uiLocalePreference: "zh-CN",
              podcastSpeed: 1.5,
              autoPronounce: false,
              activeWordbookWords: ["stale-account-word"],
            },
          }),
          "podcast-downloads": JSON.stringify({
            version: 0,
            state: {
              downloads: {
                "scope-a:42": {
                  episode,
                  localPath: "file:///fixture/account-a.mp3",
                  size: 1024,
                  downloadedAt: 1000,
                  scopeId: "scope-a",
                },
              },
              activeDownloads: {
                "scope-b:42": {
                  episodeId: 42,
                  episode,
                  progress: 0.4,
                  status: "paused",
                  resumeData: "fixture-resume-data",
                  scopeId: "scope-b",
                },
              },
            },
          }),
        },
        asyncReads,
      );
      const stores = await import("@lumoralingo/store");
      const { useSettingsStore, useDownloadStore } = stores;
      const setSpeed = useSettingsStore.getState().setPodcastSpeed;
      const removeDownload = useDownloadStore.getState().removeDownload;
      expect(useSettingsStore.persist.hasHydrated()).toBe(false);
      expect(useDownloadStore.persist.hasHydrated()).toBe(false);
      expect(storage.getItem).not.toHaveBeenCalled();
      expect(storage.setItem).not.toHaveBeenCalled();

      const hydration = waitForHydration(stores);
      stores.setStorageAdapter(storage);
      await hydration;

      expect(useSettingsStore.getState()).toMatchObject({
        theme: "dark",
        uiLocalePreference: "zh-CN",
        podcastSpeed: 1.5,
        autoPronounce: false,
        activeWordbookWords: [],
      });
      expect(useSettingsStore.getState().setPodcastSpeed).toBe(setSpeed);
      expect(useDownloadStore.getState().removeDownload).toBe(removeDownload);
      expect(useDownloadStore.getState().downloads["scope-a:42"]).toMatchObject(
        {
          localPath: "file:///fixture/account-a.mp3",
          scopeId: "scope-a",
        },
      );
      expect(
        useDownloadStore.getState().activeDownloads["scope-b:42"],
      ).toMatchObject({
        progress: 0.4,
        status: "paused",
        resumeData: "fixture-resume-data",
        scopeId: "scope-b",
      });
      expect(storage.setItem).not.toHaveBeenCalled();
    },
  );

  it("persists explicit changes and restores scoped downloads and resume data after restart", async () => {
    const storage = createStorage();
    const stores = await import("@lumoralingo/store");
    stores.setStorageAdapter(storage);
    await waitForHydration(stores);
    expect(storage.setItem).not.toHaveBeenCalled();

    stores.useSettingsStore.getState().setPodcastSpeed(1.25);
    const downloads = stores.useDownloadStore.getState();
    downloads.addDownload(episode, "file:///fixture/a.mp3", 1024, "scope-a");
    downloads.addDownload(episode, "file:///fixture/b.mp3", 2048, "scope-b");
    const saved = () =>
      stores.useDownloadStore.getState().downloads["scope-b:42"];
    expect(saved().positionConfirmed).toBe(true);
    downloads.updateDownloadEpisode(42, { position_seconds: 9 }, "scope-b");
    expect(saved().positionConfirmed).toBe(false);
    downloads.updateDownloadEpisode(
      42,
      { position_seconds: 9 },
      "scope-b",
      "server",
    );
    downloads.updateDownloadEpisode(
      42,
      { title: "Account B episode" },
      "scope-b",
    );
    downloads.updateActiveDownload(
      42,
      {
        episode,
        progress: 0.5,
        status: "paused",
        resumeData: "resume-a",
      },
      "scope-a",
    );
    downloads.updateActiveDownload(
      42,
      {
        episode,
        progress: 0.75,
        status: "paused",
        resumeData: "resume-b",
      },
      "scope-b",
    );
    downloads.removeActiveDownload(42, "scope-a");
    downloads.removeDownload(42, "scope-a");
    await vi.waitFor(() => {
      const saved = JSON.parse(
        storage.values.get("podcast-downloads") ?? "null",
      );
      expect(Object.keys(saved.state.downloads)).toEqual(["scope-b:42"]);
      expect(Object.keys(saved.state.activeDownloads)).toEqual(["scope-b:42"]);
    });
    expect([...storage.values.keys()].sort()).toEqual([
      "lumoralingo-settings",
      "podcast-downloads",
    ]);
    expect(
      JSON.parse(storage.values.get("lumoralingo-settings")!),
    ).toMatchObject({
      version: 1,
      state: { podcastSpeed: 1.25 },
    });
    expect(JSON.parse(storage.values.get("podcast-downloads")!)).toMatchObject({
      version: 0,
      state: {
        downloads: {
          "scope-b:42": {
            episode: { title: "Account B episode", position_seconds: 9 },
            positionConfirmed: true,
          },
        },
        activeDownloads: {
          "scope-b:42": { progress: 0.75, resumeData: "resume-b" },
        },
      },
    });

    storage.setItem.mockClear();
    vi.resetModules();
    const restarted = await import("@lumoralingo/store");
    restarted.setStorageAdapter(storage);
    await waitForHydration(restarted);
    expect(restarted.useSettingsStore.getState().podcastSpeed).toBe(1.25);
    expect(restarted.useDownloadStore.getState().downloads).toEqual(
      stores.useDownloadStore.getState().downloads,
    );
    expect(restarted.useDownloadStore.getState().activeDownloads).toEqual(
      stores.useDownloadStore.getState().activeDownloads,
    );
    expect(typeof restarted.useDownloadStore.getState().removeDownload).toBe(
      "function",
    );
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("does not carry alignment or accept a late result for replaced or deleted audio", async () => {
    const stores = await import("@lumoralingo/store");
    stores.setStorageAdapter(createStorage());
    await waitForHydration(stores);
    const { getState } = stores.useDownloadStore;
    const { addDownload, removeDownload, updateDownloadSubtitleAlignment } =
      getState();
    const target = {
      episodeId: episode.id,
      scopeId: "scope-a",
      localPath: "file:///fixture/a.mp3",
      downloadedAt: 1000,
    };
    const alignment = { transcriptRevision: "r1", offsetSeconds: 37 };
    const download = () => getState().downloads["scope-a:42"];

    const clock = vi.spyOn(Date, "now").mockReturnValue(target.downloadedAt);
    addDownload(episode, target.localPath, 1024, target.scopeId);
    updateDownloadSubtitleAlignment(target, alignment);
    expect(download().subtitleAlignment).toEqual(alignment);

    clock.mockReturnValue(1001);
    addDownload(episode, target.localPath, 1024, target.scopeId);
    updateDownloadSubtitleAlignment(target, alignment);
    expect(download().subtitleAlignment).toBeUndefined();

    removeDownload(target.episodeId, target.scopeId);
    updateDownloadSubtitleAlignment(
      { ...target, downloadedAt: 1001 },
      alignment,
    );
    expect(download()).toBeUndefined();
  });

  it("does not reintroduce the retired unscoped auth snapshot", async () => {
    const storage = createStorage({
      "lumoralingo-auth-store": JSON.stringify({
        version: 0,
        state: { user: { id: "obsolete-account", role: "admin" } },
      }),
    });
    const stores = await import("@lumoralingo/store");
    const { authService } = await import("@lumoralingo/api");
    vi.spyOn(authService, "getCachedCurrentUser").mockResolvedValue(null);
    vi.spyOn(authService, "getCurrentUserWithAdmission").mockImplementation(
      async () => ({
        user: null,
        scope: authService.getSessionScope(),
        reboundFrom: null,
        isCurrent: authService.captureRuntimeGuard(),
      }),
    );
    stores.setStorageAdapter(storage);
    await waitForHydration(stores);
    expect(stores.useAuthStore.getState().user).toBeNull();
    await stores.useAuthStore.getState()._initialize();
    await vi.waitFor(() =>
      expect(storage.values.has("lumoralingo-auth-store")).toBe(false),
    );
    expect(stores.useAuthStore.getState()).toMatchObject({
      user: null,
      isInitialized: true,
      displayUntil: null,
    });
    expect(storage.getItem).not.toHaveBeenCalledWith("lumoralingo-auth-store");
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});
