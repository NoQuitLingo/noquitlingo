// @vitest-environment jsdom

import {
  act,
  cleanup,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authService,
  AuthRuntimeChangedError,
  podcastApi,
} from "@noquitlingo/api";

const mocks = vi.hoisted(() => ({
  downloadEpisodeForRuntime: vi.fn(),
  loadOfflineEpisodeIds: vi.fn<() => Promise<number[]>>(async () => []),
  removeOfflineEpisodeForRuntime: vi.fn(async () => true),
  getStorageEstimate: vi.fn(async () => ({
    used: 0,
    quota: 0,
    usedMB: "0",
    quotaMB: "0",
  })),
}));

vi.mock("../../utils/offline", () => ({
  getStorageEstimate: mocks.getStorageEstimate,
}));

vi.mock("../../utils/podcastOfflineStorage", () => ({
  clearOfflineForRuntime: vi.fn(async () => true),
  downloadEpisodeForRuntime: mocks.downloadEpisodeForRuntime,
  loadOfflineEpisodeIds: mocks.loadOfflineEpisodeIds,
  removeOfflineEpisodeForRuntime: mocks.removeOfflineEpisodeForRuntime,
}));

vi.mock("../../utils/desktopAudioLibrary", () => ({
  getDesktopAudioScopeDigest: vi.fn(async () => "a".repeat(64)),
}));

vi.mock("../../utils/desktopBridge", () => ({
  getDesktopSystemPath: vi.fn(async () => "D:/Downloads"),
  getDesktopLocalPodcastEpisodesBatch: vi.fn(async () => []),
  getDesktopLocalPodcastFeedDetail: vi.fn(async () => null),
  isDesktopRuntime: () => true,
  listDesktopTasks: vi.fn(async () => []),
  removeDesktopTask: vi.fn(async () => undefined),
  upsertDesktopLocalPodcastEpisode: vi.fn(async () => null),
  upsertDesktopTask: vi.fn(async () => undefined),
}));

import { ToastProvider, useToast } from "../../components/ui/Toast";
import { usePodcastDownloadManager } from "./usePodcastDownloadManager";

describe("usePodcastDownloadManager", () => {
  afterEach(() => {
    cleanup();
    authService.setSessionScope(null);
  });
  beforeEach(() => {
    authService.setSessionScope("scope");
    vi.clearAllMocks();
    localStorage.clear();
    mocks.loadOfflineEpisodeIds.mockResolvedValue([]);
  });

  it("keeps download hydration pending until the authenticated index has loaded", async () => {
    let finish!: (ids: number[]) => void;
    mocks.loadOfflineEpisodeIds.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { result, rerender } = renderHook(
      ({ ready }) =>
        usePodcastDownloadManager({
          desktopRuntime: true,
          authReady: ready,
          scopeRefreshKey: "scope",
          updateDesktopContentDownloadDir: vi.fn(),
          addToast: vi.fn(),
        }),
      { initialProps: { ready: false } },
    );
    expect(result.current.offlineEpisodesLoading).toBe(true);
    expect(mocks.loadOfflineEpisodeIds).not.toHaveBeenCalled();
    rerender({ ready: true });
    expect(result.current.offlineEpisodesLoading).toBe(true);
    await act(async () => finish([42]));
    expect(result.current.offlineEpisodesLoading).toBe(false);
    expect(result.current.offlineEpisodesError).toBe(false);
    expect([...result.current.offlineEpisodes]).toEqual([42]);
  });

  it("distinguishes an unavailable index from a confirmed empty index and allows retry", async () => {
    mocks.loadOfflineEpisodeIds.mockRejectedValueOnce(new Error("unavailable"));
    const { result } = renderHook(() =>
      usePodcastDownloadManager({
        desktopRuntime: true,
        authReady: true,
        scopeRefreshKey: "scope",
        updateDesktopContentDownloadDir: vi.fn(),
        addToast: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.offlineEpisodesError).toBe(true));
    expect(result.current.offlineEpisodesLoading).toBe(false);
    mocks.loadOfflineEpisodeIds.mockResolvedValueOnce([]);
    act(() => result.current.reloadOfflineEpisodes());
    await waitFor(() =>
      expect(result.current.offlineEpisodesLoading).toBe(false),
    );
    expect(result.current.offlineEpisodesError).toBe(false);
    expect([...result.current.offlineEpisodes]).toEqual([]);
  });

  it("restores pending desktop downloads after a refresh", async () => {
    localStorage.setItem(
      "noquitlingo.podcast.pendingDesktopDownloads.v2::scope",
      JSON.stringify({
        42: {
          episodeId: 42,
          title: "AEE: Are You Old-School? What This Phrase Really Means",
          updatedAt: "2026-07-06T00:00:00.000Z",
        },
      }),
    );

    const { result } = renderHook(() =>
      usePodcastDownloadManager({
        desktopRuntime: true,
        authReady: true,
        scopeRefreshKey: "scope",
        updateDesktopContentDownloadDir: vi.fn(),
        addToast: vi.fn(),
      }),
    );

    await waitFor(() =>
      expect(result.current.downloadState[42]).toEqual({
        status: "downloading",
        progress: 0,
      }),
    );
  });

  it("clears pending desktop downloads once offline ids include the episode", async () => {
    localStorage.setItem(
      "noquitlingo.podcast.pendingDesktopDownloads.v2::scope",
      JSON.stringify({
        42: {
          episodeId: 42,
          title: "Episode",
          updatedAt: "2026-07-06T00:00:00.000Z",
        },
      }),
    );
    mocks.loadOfflineEpisodeIds.mockResolvedValue([42]);

    const { result } = renderHook(() =>
      usePodcastDownloadManager({
        desktopRuntime: true,
        authReady: true,
        scopeRefreshKey: "scope",
        updateDesktopContentDownloadDir: vi.fn(),
        addToast: vi.fn(),
      }),
    );

    await waitFor(() =>
      expect(result.current.offlineEpisodes.has(42)).toBe(true),
    );
    expect(result.current.downloadState[42]).toBeUndefined();
    expect(
      localStorage.getItem(
        "noquitlingo.podcast.pendingDesktopDownloads.v2::scope",
      ),
    ).toBe("{}");
  });

  it("uses current media metadata for a retry instead of a saved address", async () => {
    const current = {
      id: 42,
      title: "Episode",
      audio_url: "https://cdn.example/current.mp3",
      guid: "episode-42",
      transcript_status: "none",
    };
    const read = vi.spyOn(podcastApi, "getEpisode").mockResolvedValue(current);
    try {
      const { result } = renderHook(() =>
        usePodcastDownloadManager({
          desktopRuntime: false,
          authReady: true,
          scopeRefreshKey: "scope",
          updateDesktopContentDownloadDir: vi.fn(),
          addToast: vi.fn(),
        }),
      );
      await act(async () => {
        await result.current.startDownload(
          { ...current, audio_url: "https://cdn.example/expired" },
          "saved",
        );
      });
      expect(mocks.downloadEpisodeForRuntime.mock.calls[0]?.[1]).toMatchObject({
        id: 42,
        audio_url: current.audio_url,
      });
    } finally {
      read.mockRestore();
    }
  });

  it("dismisses a failed transfer after its controller is gone without removing saved episodes", async () => {
    mocks.loadOfflineEpisodeIds.mockResolvedValue([99]);
    mocks.downloadEpisodeForRuntime.mockRejectedValueOnce(
      new Error("network failed"),
    );
    const { result } = renderHook(() =>
      usePodcastDownloadManager({
        desktopRuntime: false,
        authReady: true,
        scopeRefreshKey: "scope",
        updateDesktopContentDownloadDir: vi.fn(),
        addToast: vi.fn(),
      }),
    );
    await waitFor(() =>
      expect(result.current.offlineEpisodes.has(99)).toBe(true),
    );
    await act(async () => {
      await result.current.startDownload({
        id: 42,
        title: "Episode",
        audio_url: "https://cdn.example/episode.mp3",
      });
    });
    expect(result.current.downloadState[42]?.status).toBe("error");
    act(() => result.current.cancelDownload(42));
    expect(result.current.downloadState[42]).toBeUndefined();
    expect(result.current.offlineEpisodes.has(99)).toBe(true);
    expect(mocks.removeOfflineEpisodeForRuntime).not.toHaveBeenCalled();
  });

  it("shows safe download feedback without recommending a transport setting", async () => {
    mocks.downloadEpisodeForRuntime.mockRejectedValueOnce(
      Object.assign(
        new Error("Failed to fetch https://private.example/audio"),
        {
          code: "direct_download_failed",
        },
      ),
    );
    const addToast = vi.fn();
    const { result } = renderHook(() =>
      usePodcastDownloadManager({
        desktopRuntime: false,
        authReady: true,
        scopeRefreshKey: "scope",
        updateDesktopContentDownloadDir: vi.fn(),
        addToast,
      }),
    );
    await waitFor(() =>
      expect(result.current.offlineEpisodesLoading).toBe(false),
    );
    await act(async () => {
      await result.current.startDownload({
        id: 42,
        title: "Episode",
        audio_url: "https://audio.example/episode.mp3",
      });
    });
    const message = "Check your connection.";
    expect(result.current.downloadState[42]).toEqual({
      status: "error",
      progress: 0,
      error: message,
      errorCode: undefined,
      retryable: true,
    });
    expect(addToast).toHaveBeenLastCalledWith(message, "error");
  });

  it("shows only the failure notice when a podcast audio source is rejected", async () => {
    mocks.downloadEpisodeForRuntime.mockRejectedValueOnce(
      Object.assign(new Error("Insecure audio source"), {
        code: "insecure_audio_source",
      }),
    );
    const { result } = renderHook(
      () => {
        const { addToast } = useToast();
        return usePodcastDownloadManager({
          desktopRuntime: true,
          authReady: true,
          scopeRefreshKey: "scope",
          updateDesktopContentDownloadDir: vi.fn(),
          addToast,
        });
      },
      { wrapper: ToastProvider },
    );
    await waitFor(() =>
      expect(result.current.offlineEpisodesLoading).toBe(false),
    );

    await act(async () => {
      await result.current.startDownload({
        id: 42,
        title: "Episode",
        audio_url: "http://cdn.example/episode.mp3",
      });
    });

    const notices = within(
      screen.getByRole("region", { name: "Notifications" }),
    );
    expect(notices.getByRole("alert").textContent).toContain(
      "This episode uses an unencrypted audio connection",
    );
    expect(notices.queryByRole("status")).toBeNull();
  });

  it("batches desktop progress across episodes without delaying starts or reviving settled rows", async () => {
    const progress: Record<number, (received: number, total: number) => void> =
      {};
    const finish = Promise.withResolvers<void>();
    mocks.downloadEpisodeForRuntime.mockImplementation(
      (_desktop, episode, _dir, report, signal: AbortSignal) => {
        progress[episode.id] = report;
        return episode.id === 2
          ? finish.promise
          : new Promise<void>((_, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason));
            });
      },
    );
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return usePodcastDownloadManager({
        desktopRuntime: true,
        authReady: true,
        scopeRefreshKey: "scope",
        updateDesktopContentDownloadDir: vi.fn(),
        addToast: vi.fn(),
      });
    });
    await waitFor(() =>
      expect(result.current.offlineEpisodesLoading).toBe(false),
    );
    const start = (id: number) =>
      act(async () => {
        void result.current.startDownload({
          id,
          title: `Episode ${id}`,
          audio_url: `https://cdn.example/${id}.mp3`,
        });
      });

    vi.useFakeTimers();
    try {
      await start(1);
      act(() => progress[1](1, 100));
      await start(2);
      expect(result.current.downloadState[2]?.status).toBe("downloading");
      const beforeBurst = renders;
      // Separate IPC deliveries, not a single React-batched event.
      for (let i = 2; i <= 20; i++) {
        act(() => progress[1](i, 100));
        act(() => progress[2](i, 50));
      }
      act(() => vi.advanceTimersByTime(300));
      expect(renders - beforeBurst).toBe(1);
      expect(result.current.downloadState[1]?.progress).toBe(20);
      expect(result.current.downloadState[2]?.progress).toBe(40);

      await act(async () => {
        progress[1](30, 100);
        progress[2](50, 50);
        result.current.cancelDownload(1);
        finish.resolve();
      });
      expect([...result.current.offlineEpisodes]).toEqual([2]);
      act(() => vi.advanceTimersByTime(300));
      expect(result.current.downloadState).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps duplicate and indeterminate progress updates stable", async () => {
    let onProgress: ((received: number, total: number) => void) | undefined;
    let finishDownload: (() => void) | undefined;

    mocks.downloadEpisodeForRuntime.mockImplementation(
      async (_desktopRuntime, _episode, _directory, progressCallback) => {
        onProgress = progressCallback;
        await new Promise<void>((resolve) => {
          finishDownload = resolve;
        });
      },
    );

    const renderedProgress: Array<number | undefined> = [];
    const { result } = renderHook(() => {
      const value = usePodcastDownloadManager({
        desktopRuntime: false,
        authReady: true,
        scopeRefreshKey: "scope",
        updateDesktopContentDownloadDir: vi.fn(),
        addToast: vi.fn(),
      });
      renderedProgress.push(value.downloadState[42]?.progress);
      return value;
    });

    void act(() => {
      void result.current.startDownload({
        id: 42,
        title: "Episode",
        audio_url: "https://cdn.example/episode.mp3",
      });
    });

    await waitFor(() => expect(onProgress).toBeDefined());
    await waitFor(() =>
      expect(result.current.downloadState[42]?.progress).toBe(0),
    );

    act(() => onProgress?.(1, 0));
    expect(result.current.downloadState[42]?.progress).toBe(0);

    act(() => onProgress?.(1, 100));
    await waitFor(() =>
      expect(result.current.downloadState[42]?.progress).toBe(1),
    );

    act(() => onProgress?.(1, 100));
    expect(result.current.downloadState[42]?.progress).toBe(1);
    expect(renderedProgress).not.toContain(Infinity);

    act(() => finishDownload?.());
    await waitFor(() =>
      expect(result.current.downloadState[42]).toBeUndefined(),
    );
  });

  it("preserves legacy pending records without displaying them in the current account", async () => {
    localStorage.setItem(
      "noquitlingo.podcast.pendingDesktopDownloads.v1",
      JSON.stringify({
        42: {
          episodeId: 42,
          title: "Legacy account title",
          updatedAt: "2026-07-06T00:00:00.000Z",
        },
      }),
    );
    const { result } = renderHook(() =>
      usePodcastDownloadManager({
        desktopRuntime: true,
        authReady: true,
        scopeRefreshKey: "scope",
        updateDesktopContentDownloadDir: vi.fn(),
        addToast: vi.fn(),
      }),
    );
    await waitFor(() =>
      expect(mocks.loadOfflineEpisodeIds).toHaveBeenCalledOnce(),
    );
    expect(result.current.downloadState).toEqual({});
    expect(
      localStorage.getItem("noquitlingo.podcast.pendingDesktopDownloads.v1"),
    ).toContain("Legacy account title");
  });

  it("ignores obsolete scope failures but reports actual index failures safely", async () => {
    const addToast = vi.fn();
    mocks.loadOfflineEpisodeIds.mockRejectedValueOnce(
      new AuthRuntimeChangedError(),
    );
    const { rerender } = renderHook(
      ({ refresh }) =>
        usePodcastDownloadManager({
          desktopRuntime: false,
          authReady: true,
          scopeRefreshKey: refresh,
          updateDesktopContentDownloadDir: vi.fn(),
          addToast,
        }),
      { initialProps: { refresh: "first" } },
    );
    await waitFor(() =>
      expect(mocks.loadOfflineEpisodeIds).toHaveBeenCalledOnce(),
    );
    expect(addToast).not.toHaveBeenCalled();
    mocks.loadOfflineEpisodeIds.mockRejectedValueOnce(
      new Error("private path/token"),
    );
    rerender({ refresh: "second" });
    await waitFor(() => expect(addToast).toHaveBeenCalledOnce());
    expect(addToast.mock.calls[0]?.[0]).not.toContain("private");
  });

  it("restores linked downloads and refuses late boot results after a runtime change", async () => {
    let finish!: (ids: number[]) => void;
    mocks.loadOfflineEpisodeIds.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { result, rerender } = renderHook(
      ({ scope }) =>
        usePodcastDownloadManager({
          desktopRuntime: true,
          authReady: true,
          scopeRefreshKey: scope,
          updateDesktopContentDownloadDir: vi.fn(),
          addToast: vi.fn(),
        }),
      { initialProps: { scope: "scope" } },
    );
    await waitFor(() =>
      expect(mocks.loadOfflineEpisodeIds).toHaveBeenCalledOnce(),
    );
    mocks.loadOfflineEpisodeIds.mockResolvedValueOnce([99]);
    authService.setSessionScope("other");
    rerender({ scope: "other" });
    await waitFor(() =>
      expect(result.current.offlineEpisodes.has(99)).toBe(true),
    );
    expect(result.current.offlineEpisodesLoading).toBe(false);
    await act(async () => finish([42]));
    expect(result.current.offlineEpisodesLoading).toBe(false);
    expect([...result.current.offlineEpisodes]).toEqual([99]);
  });

  it("does not publish a late completed download or pending title in the new runtime", async () => {
    let finish!: () => void;
    mocks.downloadEpisodeForRuntime.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const addToast = vi.fn();
    const { result, rerender } = renderHook(
      ({ scope }) =>
        usePodcastDownloadManager({
          desktopRuntime: true,
          authReady: true,
          scopeRefreshKey: scope,
          updateDesktopContentDownloadDir: vi.fn(),
          addToast,
        }),
      { initialProps: { scope: "scope" } },
    );
    await waitFor(() =>
      expect(mocks.loadOfflineEpisodeIds).toHaveBeenCalledOnce(),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.startDownload({
        id: 42,
        title: "Old account episode",
        audio_url: "https://example/audio.mp3",
      });
    });
    await waitFor(() => expect(finish).toBeDefined());
    authService.setSessionScope("other");
    rerender({ scope: "other" });
    await act(async () => {
      finish();
      await pending;
    });
    expect(result.current.offlineEpisodes.has(42)).toBe(false);
    expect(result.current.downloadState[42]).toBeUndefined();
    expect(
      localStorage.getItem(
        "noquitlingo.podcast.pendingDesktopDownloads.v2::other",
      ),
    ).toBeNull();
    expect(addToast.mock.calls.filter((row) => row[1] === "success")).toEqual(
      [],
    );
  });
});
