// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

vi.mock("../../utils/podcastOfflineScope", () => ({
  getPodcastOfflineScope: () => ({ scopeHash: "scope" }),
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

import { usePodcastDownloadManager } from "./usePodcastDownloadManager";

describe("usePodcastDownloadManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.loadOfflineEpisodeIds.mockResolvedValue([]);
  });

  it("restores pending desktop downloads after a refresh", async () => {
    localStorage.setItem(
      "lumoralingo.podcast.pendingDesktopDownloads.v1",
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
      "lumoralingo.podcast.pendingDesktopDownloads.v1",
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
      localStorage.getItem("lumoralingo.podcast.pendingDesktopDownloads.v1"),
    ).toBe("{}");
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
});
