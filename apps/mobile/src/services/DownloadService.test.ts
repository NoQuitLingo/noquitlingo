import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PodcastEpisode } from "@lumoralingo/api";

type TestActiveDownload = {
  episodeId: number;
  episode?: PodcastEpisode;
  progress: number;
  status: "pending" | "downloading" | "paused" | "error";
  scopeId?: string;
  error?: string;
};

type TestDownloadResult = {
  uri: string;
  headers: Record<string, string>;
  status: number;
};

type TestDownloadProgressCallback = (progress: {
  totalBytesWritten: number;
  totalBytesExpectedToWrite: number;
}) => void;

const mocks = vi.hoisted(() => {
  const storeState = {
    downloads: {} as Record<string, unknown>,
    activeDownloads: {} as Record<string, TestActiveDownload>,
    addDownload: vi.fn(),
    removeDownload: vi.fn(),
    removeActiveDownload: vi.fn(),
    updateActiveDownload: vi.fn(),
  };
  const settingsState = {
    podcastProxyPlaybackEnabled: false,
  };

  return {
    storeState,
    settingsState,
    getInfoAsync: vi.fn(),
    makeDirectoryAsync: vi.fn(),
    deleteAsync: vi.fn(),
    downloadAsync: vi.fn(),
    createDownloadResumable: vi.fn(),
    getActiveMobilePersistenceScope: vi.fn(),
    ensurePodcastAudioRelayAllowed: vi.fn(),
    buildPodcastBackendProxyPlaybackUri: vi.fn(),
    showNativeNotice: vi.fn(),
    haptic: vi.fn(),
  };
});

vi.mock("@lumoralingo/store", () => {
  const useDownloadStore = Object.assign(vi.fn(), {
    getState: vi.fn(() => mocks.storeState),
  });
  const useSettingsStore = Object.assign(vi.fn(), {
    getState: vi.fn(() => mocks.settingsState),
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

vi.mock("../lib/mobileHaptics", () => ({ playMobileHaptic: mocks.haptic }));

vi.mock("../lib/persistenceScope", () => ({
  getActiveMobilePersistenceScope: mocks.getActiveMobilePersistenceScope,
}));

vi.mock("@lumoralingo/shared/client-policy", () => ({
  ensurePodcastAudioRelayAllowed: mocks.ensurePodcastAudioRelayAllowed,
}));

vi.mock("../utils/podcastProxyUrl", () => ({
  buildPodcastBackendProxyPlaybackUri:
    mocks.buildPodcastBackendProxyPlaybackUri,
}));

vi.mock("../components/ui/nativeNotice", () => ({
  showNativeNotice: mocks.showNativeNotice,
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

async function waitForDownloadResumable(expectedCallCount = 1) {
  for (
    let i = 0;
    i < 10 &&
    mocks.createDownloadResumable.mock.calls.length < expectedCallCount;
    i += 1
  ) {
    await Promise.resolve();
  }

  expect(mocks.createDownloadResumable).toHaveBeenCalledTimes(
    expectedCallCount,
  );
  return mocks.createDownloadResumable.mock.calls[
    expectedCallCount - 1
  ][3] as TestDownloadProgressCallback;
}

function progressUpdates() {
  return mocks.storeState.updateActiveDownload.mock.calls
    .map(([, update]) => update.progress)
    .filter((progress): progress is number => typeof progress === "number");
}

function emitProgress(
  callback: TestDownloadProgressCallback,
  totalBytesWritten: number,
  totalBytesExpectedToWrite = 1000,
) {
  callback({ totalBytesWritten, totalBytesExpectedToWrite });
}

describe("DownloadService", () => {
  it.each([false, true])(
    "rejects HTTP before creating a transfer (proxy: %s)",
    async (proxyEnabled) => {
      mocks.settingsState.podcastProxyPlaybackEnabled = proxyEnabled;
      mocks.ensurePodcastAudioRelayAllowed.mockResolvedValue(proxyEnabled);
      await downloadService.downloadEpisode({
        id: 42,
        title: "Insecure episode",
        audio_url: "http://media.example/episode.mp3",
      } as PodcastEpisode);
      expect(mocks.createDownloadResumable).not.toHaveBeenCalled();
      expect(mocks.buildPodcastBackendProxyPlaybackUri).not.toHaveBeenCalled();
      expect(mocks.storeState.activeDownloads["scope-a:42"]).toMatchObject({
        status: "error",
        error: "insecure_audio_source",
      });
      expect(mocks.storeState.addDownload).not.toHaveBeenCalled();
    },
  );

  it("preserves a structured upstream policy failure and never saves its response as audio", async () => {
    mocks.settingsState.podcastProxyPlaybackEnabled = true;
    mocks.ensurePodcastAudioRelayAllowed.mockResolvedValue(true);
    mocks.downloadAsync.mockResolvedValueOnce({
      uri: "file:///failed.mp3",
      status: 422,
      headers: { "x-podcast-error-code": "insecure_audio_source" },
    });
    await downloadService.downloadEpisode({
      id: 42,
      title: "Blocked redirect",
      audio_url: "https://media.example/episode.mp3",
    } as PodcastEpisode);
    expect(mocks.storeState.activeDownloads["scope-a:42"]).toMatchObject({
      status: "error",
      error: "insecure_audio_source",
    });
    expect(mocks.storeState.addDownload).not.toHaveBeenCalled();
    expect(mocks.deleteAsync).toHaveBeenCalledWith("file:///failed.mp3", {
      idempotent: true,
    });
  });
  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    mocks.storeState.downloads = {};
    mocks.storeState.activeDownloads = {};
    mocks.settingsState.podcastProxyPlaybackEnabled = false;
    mocks.ensurePodcastAudioRelayAllowed.mockReset().mockResolvedValue(false);
    mocks.storeState.updateActiveDownload.mockImplementation(
      (
        episodeId: number,
        update: Partial<TestActiveDownload>,
        scopeId?: string,
      ) => {
        const nextScopeId = update.scopeId ?? scopeId;
        const key = nextScopeId
          ? `${nextScopeId}:${episodeId}`
          : String(episodeId);
        const previous = mocks.storeState.activeDownloads[key];
        mocks.storeState.activeDownloads = {
          ...mocks.storeState.activeDownloads,
          [key]: {
            episodeId,
            progress: 0,
            status: "pending",
            ...previous,
            ...update,
            scopeId: nextScopeId ?? previous?.scopeId,
          },
        };
      },
    );
    mocks.storeState.removeActiveDownload.mockImplementation(
      (episodeId: number, scopeId?: string) => {
        mocks.storeState.activeDownloads = Object.fromEntries(
          Object.entries(mocks.storeState.activeDownloads).filter(
            ([, item]) =>
              item.episodeId !== episodeId ||
              (scopeId ? item.scopeId !== scopeId : false),
          ),
        );
      },
    );
    mocks.getActiveMobilePersistenceScope.mockResolvedValue({
      scopeId: "scope-a",
    });
    mocks.buildPodcastBackendProxyPlaybackUri.mockResolvedValue(
      "https://proxy.example/audio.mp3",
    );
    mocks.getInfoAsync.mockResolvedValue({ exists: true, size: 1234 });
    mocks.downloadAsync.mockResolvedValue({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    } satisfies TestDownloadResult);
    mocks.createDownloadResumable.mockReturnValue({
      downloadAsync: mocks.downloadAsync,
      pauseAsync: vi.fn(),
      resumeAsync: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("purges a captured account's downloads without deleting another owner's colliding file", async () => {
    const record = (id: number, scopeId: string, localPath: string) => ({
      episode: { id },
      scopeId,
      localPath,
    });
    mocks.storeState.downloads = {
      "scope-a:1": record(
        1,
        "scope-a",
        "file:///documents/podcasts/private-a.mp3",
      ),
      "scope-a:2": record(
        2,
        "scope-a",
        "file:///documents/podcasts/shared.mp3",
      ),
      "scope-b:2": record(
        2,
        "scope-b",
        "file:///documents/podcasts/shared.mp3",
      ),
    };
    mocks.storeState.removeDownload.mockImplementation(
      (episodeId: number, scopeId: string) => {
        delete mocks.storeState.downloads[`${scopeId}:${episodeId}`];
      },
    );
    mocks.getActiveMobilePersistenceScope.mockResolvedValue({
      scopeId: "scope-b",
    });
    await downloadService.purgeScope("scope-a");
    expect(mocks.deleteAsync.mock.calls.map(([path]) => path)).toEqual([
      "file:///documents/podcasts/private-a.mp3",
    ]);
    expect(Object.keys(mocks.storeState.downloads)).toEqual(["scope-b:2"]);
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

  it("throttles frequent native progress callbacks and publishes final progress", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const downloadResult = deferred<TestDownloadResult>();
    mocks.downloadAsync.mockReturnValueOnce(downloadResult.promise);

    const episode = {
      id: 42,
      title: "Progress-heavy episode",
      audio_url: "https://example.com/audio.mp3",
    } as PodcastEpisode;

    const downloadPromise = downloadService.downloadEpisode(episode, true);
    const callback = await waitForDownloadResumable();

    expect(mocks.haptic).not.toHaveBeenCalled();
    expect(progressUpdates()).toEqual([0]);

    for (let i = 1; i <= 4; i += 1) {
      vi.setSystemTime(i * 100);
      emitProgress(callback, i * 10);
    }
    expect(progressUpdates()).toEqual([0]);

    for (let i = 5; i <= 30; i += 1) {
      vi.setSystemTime(i * 100);
      emitProgress(callback, i * 10);
    }

    downloadResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    await downloadPromise;

    expect(progressUpdates()).toEqual([0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 1]);
    expect(mocks.haptic).toHaveBeenCalledExactlyOnceWith(
      "complete",
      expect.any(Function),
    );
    expect(mocks.storeState.addDownload).toHaveBeenCalledWith(
      episode,
      "file:///documents/podcasts/scope-a/42.mp3",
      1234,
      "scope-a",
    );
    expect(mocks.storeState.removeActiveDownload).toHaveBeenCalledWith(
      episode.id,
      "scope-a",
    );

    const finalProgressCallIndex =
      mocks.storeState.updateActiveDownload.mock.calls
        .map(([, update]) => update.progress)
        .lastIndexOf(1);
    expect(finalProgressCallIndex).toBeGreaterThanOrEqual(0);
    expect(
      mocks.storeState.updateActiveDownload.mock.invocationCallOrder[
        finalProgressCallIndex
      ],
    ).toBeLessThan(
      mocks.storeState.removeActiveDownload.mock.invocationCallOrder[0],
    );
  });

  it("forces a progress update after max silence even when progress delta is small", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const downloadResult = deferred<TestDownloadResult>();
    mocks.downloadAsync.mockReturnValueOnce(downloadResult.promise);

    const episode = {
      id: 42,
      title: "Slow trickle episode",
      audio_url: "https://example.com/audio.mp3",
    } as PodcastEpisode;

    const downloadPromise = downloadService.downloadEpisode(episode);
    const callback = await waitForDownloadResumable();

    vi.setSystemTime(500);
    emitProgress(callback, 1, 1000);
    vi.setSystemTime(1000);
    emitProgress(callback, 2, 1000);
    vi.setSystemTime(1500);
    emitProgress(callback, 3, 1000);
    expect(progressUpdates()).toEqual([0]);

    vi.setSystemTime(2000);
    emitProgress(callback, 4, 1000);
    expect(progressUpdates()).toEqual([0, 0.004]);

    downloadResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    await downloadPromise;

    expect(progressUpdates()).toEqual([0, 0.004, 1]);
  });

  it("ignores late native progress callbacks after canceling a download", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const downloadResult = deferred<TestDownloadResult>();
    mocks.downloadAsync.mockReturnValueOnce(downloadResult.promise);

    const episode = {
      id: 42,
      title: "Canceled progress episode",
      audio_url: "https://example.com/audio.mp3",
    } as PodcastEpisode;

    const downloadPromise = downloadService.downloadEpisode(episode);
    const callback = await waitForDownloadResumable();

    await downloadService.cancelDownload(episode.id);
    mocks.storeState.updateActiveDownload.mockClear();

    vi.setSystemTime(1000);
    emitProgress(callback, 500, 1000);

    expect(mocks.storeState.updateActiveDownload).not.toHaveBeenCalled();
    expect(mocks.storeState.activeDownloads).toEqual({});

    downloadResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    await downloadPromise;
  });

  it("does not add a canceled download when the native result resolves late", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const downloadResult = deferred<TestDownloadResult>();
    mocks.downloadAsync.mockReturnValueOnce(downloadResult.promise);

    const episode = {
      id: 42,
      title: "Canceled result episode",
      audio_url: "https://example.com/audio.mp3",
    } as PodcastEpisode;

    const downloadPromise = downloadService.downloadEpisode(episode);
    await waitForDownloadResumable();
    await downloadService.cancelDownload(episode.id);

    mocks.storeState.updateActiveDownload.mockClear();
    mocks.storeState.addDownload.mockClear();
    mocks.storeState.removeActiveDownload.mockClear();

    downloadResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    await downloadPromise;

    expect(mocks.storeState.updateActiveDownload).not.toHaveBeenCalled();
    expect(mocks.storeState.addDownload).not.toHaveBeenCalled();
    expect(mocks.storeState.removeActiveDownload).not.toHaveBeenCalled();
    expect(mocks.storeState.activeDownloads).toEqual({});
  });

  it("keeps cancellation isolated to the matching scoped download", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const canceledResult = deferred<TestDownloadResult>();
    const activeResult = deferred<TestDownloadResult>();
    mocks.downloadAsync
      .mockReturnValueOnce(canceledResult.promise)
      .mockReturnValueOnce(activeResult.promise);

    const canceledEpisode = {
      id: 42,
      title: "Canceled isolated episode",
      audio_url: "https://example.com/canceled.mp3",
    } as PodcastEpisode;
    const activeEpisode = {
      id: 43,
      title: "Still active episode",
      audio_url: "https://example.com/active.mp3",
    } as PodcastEpisode;

    const canceledPromise = downloadService.downloadEpisode(canceledEpisode);
    const canceledCallback = await waitForDownloadResumable(1);
    const activePromise = downloadService.downloadEpisode(activeEpisode);
    const activeCallback = await waitForDownloadResumable(2);

    await downloadService.cancelDownload(canceledEpisode.id);
    mocks.storeState.updateActiveDownload.mockClear();
    mocks.storeState.addDownload.mockClear();
    mocks.storeState.removeActiveDownload.mockClear();

    vi.setSystemTime(1000);
    emitProgress(canceledCallback, 500, 1000);
    emitProgress(activeCallback, 500, 1000);

    expect(mocks.storeState.updateActiveDownload.mock.calls).toEqual([
      [activeEpisode.id, { progress: 0.5, scopeId: "scope-a" }, "scope-a"],
    ]);

    canceledResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    activeResult.resolve({
      uri: "file:///documents/podcasts/scope-a/43.mp3",
      headers: {},
      status: 200,
    });
    await Promise.all([canceledPromise, activePromise]);

    expect(mocks.storeState.updateActiveDownload.mock.calls).toEqual([
      [activeEpisode.id, { progress: 0.5, scopeId: "scope-a" }, "scope-a"],
      [activeEpisode.id, { progress: 1, scopeId: "scope-a" }, "scope-a"],
    ]);
    expect(mocks.storeState.addDownload).toHaveBeenCalledTimes(1);
    expect(mocks.storeState.addDownload).toHaveBeenCalledWith(
      activeEpisode,
      "file:///documents/podcasts/scope-a/43.mp3",
      1234,
      "scope-a",
    );
    expect(mocks.storeState.removeActiveDownload).toHaveBeenCalledTimes(1);
    expect(mocks.storeState.removeActiveDownload).toHaveBeenCalledWith(
      activeEpisode.id,
      "scope-a",
    );
  });

  it("downloads directly without clearing the saved relay opt-in when policy denies relay", async () => {
    mocks.settingsState.podcastProxyPlaybackEnabled = true;
    const publisherUri = "https://example.com/audio.mp3";
    await downloadService.downloadEpisode({
      id: 42,
      title: "Direct episode",
      audio_url: publisherUri,
    } as PodcastEpisode);

    expect(mocks.buildPodcastBackendProxyPlaybackUri).not.toHaveBeenCalled();
    expect(mocks.createDownloadResumable.mock.calls[0]?.[0]).toBe(publisherUri);
    expect(mocks.settingsState.podcastProxyPlaybackEnabled).toBe(true);
  });

  it("does not create a native download after canceling during proxy URL build", async () => {
    const proxyUri = deferred<string>();
    mocks.settingsState.podcastProxyPlaybackEnabled = true;
    mocks.ensurePodcastAudioRelayAllowed.mockResolvedValue(true);
    mocks.buildPodcastBackendProxyPlaybackUri.mockReturnValueOnce(
      proxyUri.promise,
    );

    const episode = {
      id: 42,
      title: "Canceled proxy build episode",
      audio_url: "https://example.com/audio.mp3",
    } as PodcastEpisode;

    const downloadPromise = downloadService.downloadEpisode(episode);
    for (
      let i = 0;
      i < 10 &&
      mocks.buildPodcastBackendProxyPlaybackUri.mock.calls.length === 0;
      i += 1
    ) {
      await Promise.resolve();
    }
    expect(mocks.buildPodcastBackendProxyPlaybackUri).toHaveBeenCalledWith(
      episode.id,
    );

    await downloadService.cancelDownload(episode.id);
    expect(mocks.storeState.activeDownloads).toEqual({});

    mocks.storeState.updateActiveDownload.mockClear();
    mocks.storeState.addDownload.mockClear();
    mocks.storeState.removeActiveDownload.mockClear();
    proxyUri.resolve("https://proxy.example/audio.mp3");
    await downloadPromise;

    expect(mocks.createDownloadResumable).not.toHaveBeenCalled();
    expect(mocks.downloadAsync).not.toHaveBeenCalled();
    expect(mocks.storeState.updateActiveDownload).not.toHaveBeenCalled();
    expect(mocks.storeState.addDownload).not.toHaveBeenCalled();
    expect(mocks.storeState.removeActiveDownload).not.toHaveBeenCalled();
    expect(mocks.storeState.activeDownloads).toEqual({});
  });

  it("does not finalize success while cancel pause is still pending", async () => {
    const downloadResult = deferred<TestDownloadResult>();
    const pauseResult = deferred<void>();
    const pauseAsync = vi.fn(() => pauseResult.promise);
    mocks.downloadAsync.mockReturnValueOnce(downloadResult.promise);
    mocks.createDownloadResumable.mockReturnValueOnce({
      downloadAsync: mocks.downloadAsync,
      pauseAsync,
      resumeAsync: vi.fn(),
    });

    const episode = {
      id: 42,
      title: "Canceled during pending native pause",
      audio_url: "https://example.com/audio.mp3",
    } as PodcastEpisode;

    const downloadPromise = downloadService.downloadEpisode(episode);
    await waitForDownloadResumable();

    const cancelPromise = downloadService.cancelDownload(episode.id);
    for (let i = 0; i < 10 && pauseAsync.mock.calls.length === 0; i += 1) {
      await Promise.resolve();
    }
    expect(pauseAsync).toHaveBeenCalledTimes(1);

    mocks.storeState.updateActiveDownload.mockClear();
    mocks.storeState.addDownload.mockClear();
    downloadResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    await downloadPromise;

    const lateUpdateCalls =
      mocks.storeState.updateActiveDownload.mock.calls.slice();
    const lateAddCalls = mocks.storeState.addDownload.mock.calls.slice();

    pauseResult.resolve();
    await cancelPromise;

    expect(lateUpdateCalls).toEqual([]);
    expect(lateAddCalls).toEqual([]);
    expect(mocks.storeState.activeDownloads).toEqual({});
    expect(mocks.deleteAsync).toHaveBeenCalledWith(
      "file:///documents/podcasts/vtgppk/42.mp3",
      { idempotent: true },
    );
  });

  it("keeps stale same-episode attempt events from updating a retry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const oldResult = deferred<TestDownloadResult>();
    const retryResult = deferred<TestDownloadResult>();
    const oldPause = deferred<void>();
    const oldPauseAsync = vi.fn(() => oldPause.promise);
    mocks.downloadAsync
      .mockReturnValueOnce(oldResult.promise)
      .mockReturnValueOnce(retryResult.promise);
    mocks.createDownloadResumable
      .mockReturnValueOnce({
        downloadAsync: mocks.downloadAsync,
        pauseAsync: oldPauseAsync,
        resumeAsync: vi.fn(),
      })
      .mockReturnValueOnce({
        downloadAsync: mocks.downloadAsync,
        pauseAsync: vi.fn(),
        resumeAsync: vi.fn(),
      });

    const episode = {
      id: 42,
      title: "Same episode retry",
      audio_url: "https://example.com/audio.mp3",
    } as PodcastEpisode;

    const oldPromise = downloadService.downloadEpisode(episode);
    const oldCallback = await waitForDownloadResumable(1);

    const cancelPromise = downloadService.cancelDownload(episode.id);
    for (let i = 0; i < 10 && oldPauseAsync.mock.calls.length === 0; i += 1) {
      await Promise.resolve();
    }
    expect(oldPauseAsync).toHaveBeenCalledTimes(1);
    expect(mocks.storeState.activeDownloads).toEqual({});

    const retryPromise = downloadService.downloadEpisode(episode);
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
    expect(mocks.createDownloadResumable).toHaveBeenCalledTimes(1);

    oldPause.resolve();
    await cancelPromise;
    const retryCallback = await waitForDownloadResumable(2);

    mocks.storeState.updateActiveDownload.mockClear();
    mocks.storeState.addDownload.mockClear();
    mocks.storeState.removeActiveDownload.mockClear();
    mocks.deleteAsync.mockClear();

    vi.setSystemTime(1000);
    emitProgress(oldCallback, 500, 1000);
    oldResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    await oldPromise;

    expect(mocks.storeState.updateActiveDownload).not.toHaveBeenCalled();
    expect(mocks.storeState.addDownload).not.toHaveBeenCalled();
    expect(mocks.storeState.removeActiveDownload).not.toHaveBeenCalled();
    expect(Object.values(mocks.storeState.activeDownloads)).toEqual([
      expect.objectContaining({
        episodeId: episode.id,
        progress: 0,
        status: "downloading",
        scopeId: "scope-a",
      }),
    ]);

    emitProgress(retryCallback, 500, 1000);
    retryResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    await retryPromise;

    expect(mocks.storeState.updateActiveDownload.mock.calls).toEqual([
      [episode.id, { progress: 0.5, scopeId: "scope-a" }, "scope-a"],
      [episode.id, { progress: 1, scopeId: "scope-a" }, "scope-a"],
    ]);
    expect(mocks.storeState.addDownload).toHaveBeenCalledTimes(1);
    expect(mocks.storeState.addDownload).toHaveBeenCalledWith(
      episode,
      "file:///documents/podcasts/scope-a/42.mp3",
      1234,
      "scope-a",
    );
    expect(mocks.storeState.removeActiveDownload).toHaveBeenCalledTimes(1);
    expect(mocks.storeState.removeActiveDownload).toHaveBeenCalledWith(
      episode.id,
      "scope-a",
    );

    expect(mocks.deleteAsync).not.toHaveBeenCalled();
  });

  it("keeps stale same-episode rejection from marking a retry as error", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const oldResult = deferred<TestDownloadResult>();
    const retryResult = deferred<TestDownloadResult>();
    const oldPause = deferred<void>();
    const oldPauseAsync = vi.fn(() => oldPause.promise);
    mocks.downloadAsync
      .mockReturnValueOnce(oldResult.promise)
      .mockReturnValueOnce(retryResult.promise);
    mocks.createDownloadResumable
      .mockReturnValueOnce({
        downloadAsync: mocks.downloadAsync,
        pauseAsync: oldPauseAsync,
        resumeAsync: vi.fn(),
      })
      .mockReturnValueOnce({
        downloadAsync: mocks.downloadAsync,
        pauseAsync: vi.fn(),
        resumeAsync: vi.fn(),
      });

    const episode = {
      id: 42,
      title: "Same episode retry after stale rejection",
      audio_url: "https://example.com/audio.mp3",
    } as PodcastEpisode;

    const oldPromise = downloadService.downloadEpisode(episode);
    await waitForDownloadResumable(1);

    const cancelPromise = downloadService.cancelDownload(episode.id);
    for (let i = 0; i < 10 && oldPauseAsync.mock.calls.length === 0; i += 1) {
      await Promise.resolve();
    }
    expect(oldPauseAsync).toHaveBeenCalledTimes(1);

    const retryPromise = downloadService.downloadEpisode(episode);
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
    expect(mocks.createDownloadResumable).toHaveBeenCalledTimes(1);

    oldPause.resolve();
    await cancelPromise;
    const retryCallback = await waitForDownloadResumable(2);

    mocks.storeState.updateActiveDownload.mockClear();
    mocks.storeState.addDownload.mockClear();
    mocks.storeState.removeActiveDownload.mockClear();
    mocks.deleteAsync.mockClear();

    oldResult.reject(new Error("stale failure"));
    await oldPromise;

    expect(mocks.storeState.updateActiveDownload).not.toHaveBeenCalled();
    expect(Object.values(mocks.storeState.activeDownloads)).toEqual([
      expect.objectContaining({
        episodeId: episode.id,
        progress: 0,
        status: "downloading",
        scopeId: "scope-a",
      }),
    ]);

    vi.setSystemTime(1000);
    emitProgress(retryCallback, 500, 1000);
    retryResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    await retryPromise;

    expect(mocks.storeState.updateActiveDownload.mock.calls).toEqual([
      [episode.id, { progress: 0.5, scopeId: "scope-a" }, "scope-a"],
      [episode.id, { progress: 1, scopeId: "scope-a" }, "scope-a"],
    ]);
    expect(mocks.storeState.addDownload).toHaveBeenCalledTimes(1);
    expect(mocks.storeState.addDownload).toHaveBeenCalledWith(
      episode,
      "file:///documents/podcasts/scope-a/42.mp3",
      1234,
      "scope-a",
    );
    expect(mocks.storeState.removeActiveDownload).toHaveBeenCalledWith(
      episode.id,
      "scope-a",
    );

    expect(mocks.deleteAsync).not.toHaveBeenCalled();
  });

  it("waits for pending cancel cleanup before retrying the same episode", async () => {
    const oldResult = deferred<TestDownloadResult>();
    const retryResult = deferred<TestDownloadResult>();
    const cancelDelete = deferred<void>();
    mocks.downloadAsync
      .mockReturnValueOnce(oldResult.promise)
      .mockReturnValueOnce(retryResult.promise);
    mocks.deleteAsync.mockReturnValueOnce(cancelDelete.promise);

    const episode = {
      id: 42,
      title: "Same episode retry during cleanup",
      audio_url: "https://example.com/audio.mp3",
    } as PodcastEpisode;

    const oldPromise = downloadService.downloadEpisode(episode);
    await waitForDownloadResumable(1);

    const cancelPromise = downloadService.cancelDownload(episode.id);
    for (
      let i = 0;
      i < 10 && mocks.deleteAsync.mock.calls.length === 0;
      i += 1
    ) {
      await Promise.resolve();
    }
    expect(mocks.deleteAsync).toHaveBeenCalledWith(
      "file:///documents/podcasts/vtgppk/42.mp3",
      { idempotent: true },
    );

    const retryPromise = downloadService.downloadEpisode(episode);
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
    expect(mocks.createDownloadResumable).toHaveBeenCalledTimes(1);
    expect(mocks.downloadAsync).toHaveBeenCalledTimes(1);

    cancelDelete.resolve();
    await cancelPromise;
    const retryCallback = await waitForDownloadResumable(2);

    oldResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    await oldPromise;

    emitProgress(retryCallback, 500, 1000);
    retryResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    await retryPromise;

    expect(mocks.deleteAsync.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.createDownloadResumable.mock.invocationCallOrder[1],
    );
    expect(mocks.storeState.addDownload).toHaveBeenCalledWith(
      episode,
      "file:///documents/podcasts/scope-a/42.mp3",
      1234,
      "scope-a",
    );
  });

  it.each([
    {
      reason: "Network request failed",
      code: "connection_interrupted",
      notice: {
        title: { id: "podcast:player.download.failedTitle" },
        message: { id: "podcast:player.download.failedMessage" },
      },
    },
    {
      reason: "The download could not be written to disk",
      code: "download_failed",
      notice: { message: { id: "podcast:player.download.failedNotice" } },
    },
  ])(
    "reports $code without opening the development LogBox",
    async ({ reason, code, notice }) => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const episode = {
        id: 42,
        title: "Failed download feedback",
        audio_url: "https://example.com/audio.mp3",
      } as PodcastEpisode;

      try {
        mocks.downloadAsync.mockRejectedValueOnce(new Error(reason));

        const downloadPromise = downloadService.downloadEpisode(episode, true);
        await waitForDownloadResumable();
        await downloadPromise;

        expect(mocks.storeState.activeDownloads["scope-a:42"]).toMatchObject({
          status: "error",
          error: code,
        });
        expect(mocks.showNativeNotice).toHaveBeenCalledWith({
          ...notice,
          tone: "warning",
          showIcon: false,
          dedupeKey: `podcast-download-failed:${episode.id}`,
        });
        expect(consoleError).not.toHaveBeenCalled();
        expect(mocks.haptic).toHaveBeenCalledExactlyOnceWith(
          "error",
          expect.any(Function),
        );
      } finally {
        consoleError.mockRestore();
      }
    },
  );

  it("cleans up the partial file when canceling a failed active download", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const episode = {
      id: 42,
      title: "Failed download cleanup",
      audio_url: "https://example.com/audio.mp3",
    } as PodcastEpisode;
    try {
      mocks.downloadAsync.mockRejectedValueOnce(
        new Error("Network request failed"),
      );

      const downloadPromise = downloadService.downloadEpisode(episode);
      await waitForDownloadResumable();
      await downloadPromise;

      expect(Object.values(mocks.storeState.activeDownloads)).toEqual([
        expect.objectContaining({
          episodeId: episode.id,
          status: "error",
          error: "connection_interrupted",
          scopeId: "scope-a",
        }),
      ]);

      mocks.deleteAsync.mockClear();
      await downloadService.cancelDownload(episode.id);

      expect(mocks.deleteAsync).toHaveBeenCalledWith(
        "file:///documents/podcasts/vtgppk/42.mp3",
        { idempotent: true },
      );
      expect(mocks.storeState.activeDownloads).toEqual({});
    } finally {
      consoleError.mockRestore();
    }
  });

  it("waits for the first pending cancel cleanup when cancel is repeated", async () => {
    const oldResult = deferred<TestDownloadResult>();
    const retryResult = deferred<TestDownloadResult>();
    const firstDelete = deferred<void>();
    mocks.downloadAsync
      .mockReturnValueOnce(oldResult.promise)
      .mockReturnValueOnce(retryResult.promise);
    mocks.deleteAsync.mockReturnValueOnce(firstDelete.promise);

    const episode = {
      id: 42,
      title: "Repeated cancel retry cleanup",
      audio_url: "https://example.com/audio.mp3",
    } as PodcastEpisode;

    const oldPromise = downloadService.downloadEpisode(episode);
    await waitForDownloadResumable(1);

    const firstCancelPromise = downloadService.cancelDownload(episode.id);
    for (
      let i = 0;
      i < 10 && mocks.deleteAsync.mock.calls.length === 0;
      i += 1
    ) {
      await Promise.resolve();
    }
    expect(mocks.deleteAsync).toHaveBeenCalledTimes(1);

    const secondCancelPromise = downloadService.cancelDownload(episode.id);
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
    expect(mocks.deleteAsync).toHaveBeenCalledTimes(1);

    const retryPromise = downloadService.downloadEpisode(episode);
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
    expect(mocks.createDownloadResumable).toHaveBeenCalledTimes(1);
    expect(mocks.downloadAsync).toHaveBeenCalledTimes(1);

    firstDelete.resolve();
    await Promise.all([firstCancelPromise, secondCancelPromise]);
    const retryCallback = await waitForDownloadResumable(2);

    oldResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    await oldPromise;

    emitProgress(retryCallback, 500, 1000);
    retryResult.resolve({
      uri: "file:///documents/podcasts/scope-a/42.mp3",
      headers: {},
      status: 200,
    });
    await retryPromise;

    expect(mocks.deleteAsync).toHaveBeenCalledTimes(1);
    expect(mocks.storeState.addDownload).toHaveBeenCalledWith(
      episode,
      "file:///documents/podcasts/scope-a/42.mp3",
      1234,
      "scope-a",
    );
  });
});
