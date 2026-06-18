import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PodcastEpisode } from "@lumoralingo/api";

const mocks = vi.hoisted(() => {
  const storeState = {
    downloads: {},
    activeDownloads: {},
    addDownload: vi.fn(),
    removeActiveDownload: vi.fn(),
    updateActiveDownload: vi.fn(),
  };

  return {
    storeState,
    getInfoAsync: vi.fn(),
    makeDirectoryAsync: vi.fn(),
    deleteAsync: vi.fn(),
    downloadAsync: vi.fn(),
    createDownloadResumable: vi.fn(),
    getActiveMobilePersistenceScope: vi.fn(),
  };
});

vi.mock("@lumoralingo/store", () => {
  const useDownloadStore = Object.assign(vi.fn(), {
    getState: vi.fn(() => mocks.storeState),
  });
  const useSettingsStore = Object.assign(vi.fn(), {
    getState: vi.fn(() => ({ podcastProxyPlaybackEnabled: false })),
  });
  return { useDownloadStore, useSettingsStore };
});

vi.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///documents/",
  getInfoAsync: mocks.getInfoAsync,
  makeDirectoryAsync: mocks.makeDirectoryAsync,
  deleteAsync: mocks.deleteAsync,
  createDownloadResumable: mocks.createDownloadResumable,
}));

vi.mock("../lib/persistenceScope", () => ({
  getActiveMobilePersistenceScope: mocks.getActiveMobilePersistenceScope,
}));

import { downloadService } from "./DownloadService";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("DownloadService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storeState.downloads = {};
    mocks.storeState.activeDownloads = {};
    mocks.getActiveMobilePersistenceScope.mockResolvedValue({ scopeId: "scope-a" });
    mocks.getInfoAsync.mockResolvedValue({ exists: true, size: 1234 });
    mocks.downloadAsync.mockResolvedValue({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
    });
    mocks.createDownloadResumable.mockReturnValue({
      downloadAsync: mocks.downloadAsync,
      pauseAsync: vi.fn(),
      resumeAsync: vi.fn(),
    });
  });

  it("marks an episode active before slow directory preflight finishes", async () => {
    const directoryInfo = deferred<{ exists: boolean }>();
    mocks.getInfoAsync.mockReturnValueOnce(directoryInfo.promise);

    const episode = {
      id: 42,
      title: "Slow preflight episode",
      audio_url: "https://example.com/audio.mp3",
    } as PodcastEpisode;

    const downloadPromise = downloadService.downloadEpisode(episode);
    for (
      let i = 0;
      i < 5 && mocks.getInfoAsync.mock.calls.length === 0;
      i += 1
    ) {
      await Promise.resolve();
    }
    expect(mocks.getInfoAsync).toHaveBeenCalledTimes(1);

    const earlyActiveCall = mocks.storeState.updateActiveDownload.mock.calls[0];

    directoryInfo.resolve({ exists: true });
    await downloadPromise;

    expect(earlyActiveCall).toEqual([
      episode.id,
      {
        episode,
        status: "downloading",
        progress: 0,
        scopeId: "scope-a",
      },
      "scope-a",
    ]);
  });
});
