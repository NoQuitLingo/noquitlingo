import { beforeEach, describe, expect, it, vi } from "vitest";

type DesktopAudioRecordRow = {
  episodeId: number;
  record: {
    path: string;
    size: number;
    mtimeMs: number;
    updatedAt: string;
    sourceTitle?: string;
    repair?: { sourcePath: string };
  };
};

const {
  downloadEpisodeMock,
  authFetchMock,
  saveBlobToDesktopPathMock,
  downloadPodcastEpisodeToDesktopPathMock,
  getAccessTokenMock,
  isTokenExpiredMock,
  refreshAccessTokenMock,
  getAuthBaseUrlMock,
  statDesktopPathMock,
  deleteDesktopPathMock,
  setDesktopExportedAudioPathMock,
  getValidatedDesktopExportedAudioPathMock,
  getDesktopExportedAudioRecordAsyncMock,
  listDesktopExportedAudioEpisodeIdsAsyncMock,
  listDesktopExportedAudioRecordsAsyncMock,
  pruneInvalidDesktopExportedAudioRecordsMock,
  removeDesktopExportedAudioPathMock,
  clearDesktopExportedAudioPathsMock,
  restoreDesktopExportedAudioPathsFromSearchDirectoriesMock,
} = vi.hoisted(() => ({
  downloadEpisodeMock: vi.fn(),
  authFetchMock: vi.fn(),
  saveBlobToDesktopPathMock: vi.fn(),
  downloadPodcastEpisodeToDesktopPathMock: vi.fn(),
  getAccessTokenMock: vi.fn<() => Promise<string | null>>(
    async () => "access-token",
  ),
  isTokenExpiredMock: vi.fn(async () => false),
  refreshAccessTokenMock: vi.fn(async () => undefined),
  getAuthBaseUrlMock: vi.fn(() => "https://backend.example"),
  statDesktopPathMock: vi.fn(),
  deleteDesktopPathMock: vi.fn(async () => true),
  setDesktopExportedAudioPathMock: vi.fn(),
  getValidatedDesktopExportedAudioPathMock: vi.fn(),
  getDesktopExportedAudioRecordAsyncMock: vi.fn<
    () => Promise<DesktopAudioRecordRow["record"] | null>
  >(async () => null),
  listDesktopExportedAudioEpisodeIdsAsyncMock: vi.fn<() => Promise<number[]>>(
    async () => [],
  ),
  listDesktopExportedAudioRecordsAsyncMock: vi.fn<
    () => Promise<DesktopAudioRecordRow[]>
  >(async () => []),
  pruneInvalidDesktopExportedAudioRecordsMock: vi.fn(async () => []),
  removeDesktopExportedAudioPathMock: vi.fn(async () => undefined),
  clearDesktopExportedAudioPathsMock: vi.fn(async () => undefined),
  restoreDesktopExportedAudioPathsFromSearchDirectoriesMock: vi.fn<
    (options?: unknown) => Promise<number[]>
  >(async () => []),
}));

vi.mock("../api/auth", () => ({
  authFetch: authFetchMock,
  getAccessToken: getAccessTokenMock,
  isTokenExpired: isTokenExpiredMock,
  refreshAccessToken: refreshAccessTokenMock,
  getAuthBaseUrl: getAuthBaseUrlMock,
}));

vi.mock("../api/podcast", () => ({
  downloadEpisode: downloadEpisodeMock,
}));

vi.mock("./desktopBridge", () => ({
  saveBlobToDesktopPath: saveBlobToDesktopPathMock,
  downloadPodcastEpisodeToDesktopPath: downloadPodcastEpisodeToDesktopPathMock,
  statDesktopPath: statDesktopPathMock,
  deleteDesktopPath: deleteDesktopPathMock,
}));

vi.mock("./desktopAudioLibrary", () => ({
  setDesktopExportedAudioPath: setDesktopExportedAudioPathMock,
  getValidatedDesktopExportedAudioPath:
    getValidatedDesktopExportedAudioPathMock,
  getDesktopExportedAudioRecordAsync: getDesktopExportedAudioRecordAsyncMock,
  getDesktopAudioPathsForRemoval: (record: DesktopAudioRecordRow["record"]) =>
    [record.path, record.repair?.sourcePath].filter(Boolean),
  listDesktopExportedAudioEpisodeIdsAsync:
    listDesktopExportedAudioEpisodeIdsAsyncMock,
  listDesktopExportedAudioRecordsAsync: listDesktopExportedAudioRecordsAsyncMock,
  pruneInvalidDesktopExportedAudioRecords:
    pruneInvalidDesktopExportedAudioRecordsMock,
  restoreDesktopExportedAudioPathsFromSearchDirectories:
    restoreDesktopExportedAudioPathsFromSearchDirectoriesMock,
  isDesktopPodcastFileNameCompatibleWithEpisodeTitle: (
    fileName: string,
    episodeId: number,
    episodeTitle: string,
  ) => fileName.startsWith(`${episodeId}_${episodeTitle}`),
  removeDesktopExportedAudioPath: removeDesktopExportedAudioPathMock,
  clearDesktopExportedAudioPaths: clearDesktopExportedAudioPathsMock,
}));

vi.mock("./offline", () => ({
  cacheAudioBlob: vi.fn(async () => true),
  clearPodcastCache: vi.fn(async () => true),
  downloadEpisodeForOffline: vi.fn(async () => true),
  getOfflineEpisodeIds: vi.fn(async () => []),
  removeOfflineEpisode: vi.fn(async () => true),
}));

import {
  clearOfflineForRuntime,
  downloadEpisodeForRuntime,
  loadOfflineEpisodeIds,
  removeOfflineEpisodeForRuntime,
} from "./podcastOfflineStorage";

describe("downloadEpisodeForRuntime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    downloadEpisodeMock.mockResolvedValue(
      new Blob(["audio"], { type: "audio/mpeg" }),
    );
    authFetchMock.mockResolvedValue({
      ok: true,
      headers: {
        get: (name: string) => {
          if (name === "content-length") return "5";
          if (name === "content-type") return "audio/mpeg";
          return null;
        },
      },
      body: {
        getReader: () => {
          const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])];
          let index = 0;
          return {
            read: vi.fn(async () => {
              if (index >= chunks.length) {
                return { done: true, value: undefined };
              }
              const value = chunks[index];
              index += 1;
              return { done: false, value };
            }),
          };
        },
      },
    });
    saveBlobToDesktopPathMock.mockResolvedValue({
      ok: true,
      savedPath: "D:/Downloads/podcasts/ep.mp3",
    });
    downloadPodcastEpisodeToDesktopPathMock.mockImplementation(
      async (
        _request: unknown,
        onProgress?: (received: number, total: number) => void,
      ) => {
        onProgress?.(2, 5);
        onProgress?.(5, 5);
        return {
          ok: true,
          savedPath: "D:/Downloads/podcasts/ep.mp3",
        };
      },
    );
    statDesktopPathMock.mockResolvedValue({
      exists: true,
      isDirectory: false,
      size: 5,
      mtimeMs: 10,
    });
    setDesktopExportedAudioPathMock.mockResolvedValue(undefined);
    getValidatedDesktopExportedAudioPathMock.mockResolvedValue(null);
    getDesktopExportedAudioRecordAsyncMock.mockResolvedValue(null);
    listDesktopExportedAudioEpisodeIdsAsyncMock.mockResolvedValue([]);
    listDesktopExportedAudioRecordsAsyncMock.mockResolvedValue([]);
    pruneInvalidDesktopExportedAudioRecordsMock.mockResolvedValue([]);
    removeDesktopExportedAudioPathMock.mockResolvedValue(undefined);
    restoreDesktopExportedAudioPathsFromSearchDirectoriesMock.mockResolvedValue(
      [],
    );
  });

  it("restores desktop podcast file indexes when the current index is empty", async () => {
    listDesktopExportedAudioEpisodeIdsAsyncMock.mockResolvedValue([20599]);
    restoreDesktopExportedAudioPathsFromSearchDirectoriesMock.mockResolvedValue([
      20599,
    ]);

    const ids = await loadOfflineEpisodeIds(true);

    expect(pruneInvalidDesktopExportedAudioRecordsMock).toHaveBeenCalledTimes(1);
    expect(
      restoreDesktopExportedAudioPathsFromSearchDirectoriesMock,
    ).toHaveBeenCalledTimes(1);
    expect(ids).toEqual([20599]);
  });

  it("scans desktop podcast directories when indexed downloads exist to restore missing files", async () => {
    listDesktopExportedAudioEpisodeIdsAsyncMock.mockResolvedValue([20599]);
    listDesktopExportedAudioRecordsAsyncMock.mockResolvedValue([
      {
        episodeId: 20599,
        record: {
          path: "D:/Downloads/podcasts/20599_knowing when to quit.mp3",
          size: 4096,
          mtimeMs: 99,
          updatedAt: "2026-06-04T00:00:00.000Z",
          sourceTitle: "knowing when to quit",
        },
      },
    ]);

    const ids = await loadOfflineEpisodeIds(true);

    expect(pruneInvalidDesktopExportedAudioRecordsMock).toHaveBeenCalledTimes(1);
    expect(
      restoreDesktopExportedAudioPathsFromSearchDirectoriesMock,
    ).toHaveBeenCalledTimes(1);
    expect(ids).toEqual([20599]);
  });

  it("removes indexed desktop downloads whose file name mismatches the current backend episode", async () => {
    listDesktopExportedAudioEpisodeIdsAsyncMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    listDesktopExportedAudioRecordsAsyncMock.mockResolvedValue([
      {
        episodeId: 20599,
        record: {
          path: "D:/Downloads/podcasts/20599_knowing when to quit.mp3",
          size: 4096,
          mtimeMs: 99,
          updatedAt: "2026-06-04T00:00:00.000Z",
        },
      },
    ]);
    authFetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          episode: {
            id: 20599,
            title: "Boos, Rivalries and Records: Inside the 2026 Olympics",
          },
        },
      ],
    });

    const ids = await loadOfflineEpisodeIds(true);

    expect(removeDesktopExportedAudioPathMock).toHaveBeenCalledWith(20599);
    expect(ids).toEqual([]);
  });

  it("restores Local-Only desktop downloads with local episode metadata validation", async () => {
    listDesktopExportedAudioEpisodeIdsAsyncMock.mockReset();
    listDesktopExportedAudioEpisodeIdsAsyncMock.mockResolvedValue([20599]);
    listDesktopExportedAudioRecordsAsyncMock.mockResolvedValue([
      {
        episodeId: 20599,
        record: {
          path: "D:/Downloads/podcasts/20599_knowing when to quit.mp3",
          size: 4096,
          mtimeMs: 99,
          updatedAt: "2026-06-04T00:00:00.000Z",
        },
      },
    ]);
    restoreDesktopExportedAudioPathsFromSearchDirectoriesMock.mockResolvedValue([
      20599,
    ]);
    authFetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          episode: {
            id: 20599,
            title: "knowing when to quit",
          },
        },
      ],
    });

    const ids = await loadOfflineEpisodeIds(true, {
      allowBackendMetadataLookup: false,
    });

    expect(authFetchMock).not.toHaveBeenCalled();
    expect(listDesktopExportedAudioRecordsAsyncMock).not.toHaveBeenCalled();
    expect(removeDesktopExportedAudioPathMock).not.toHaveBeenCalled();
    expect(
      restoreDesktopExportedAudioPathsFromSearchDirectoriesMock,
    ).toHaveBeenCalledWith({
      resolveExpectedTitles: expect.any(Function),
    });
    const restoreOptions =
      restoreDesktopExportedAudioPathsFromSearchDirectoriesMock.mock.calls[0]?.[0] as {
        resolveExpectedTitles?: (episodeIds: number[]) => Promise<Map<number, string>>;
      };
    await expect(restoreOptions.resolveExpectedTitles?.([20599])).resolves.toEqual(
      new Map([[20599, "knowing when to quit"]]),
    );
    expect(authFetchMock).toHaveBeenCalledWith("/api/podcast/episodes/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ episode_ids: [20599] }),
    });
    expect(ids).toEqual([20599]);
  });

  it("skips network download when desktop episode already exists locally", async () => {
    getValidatedDesktopExportedAudioPathMock.mockResolvedValue(
      "D:/Downloads/podcasts/ep.mp3",
    );

    await downloadEpisodeForRuntime(
      true,
      {
        id: 22880,
        title: "Existing Episode",
        audio_url: "https://cdn.example/ep.mp3",
      },
      "D:/Downloads/podcasts",
    );

    expect(downloadEpisodeMock).not.toHaveBeenCalled();
    expect(saveBlobToDesktopPathMock).not.toHaveBeenCalled();
  });

  it("re-indexes existing desktop file when index record is missing", async () => {
    getValidatedDesktopExportedAudioPathMock.mockResolvedValue(null);
    statDesktopPathMock.mockResolvedValueOnce({
      exists: true,
      isDirectory: false,
      size: 2048,
      mtimeMs: 88,
    });

    await downloadEpisodeForRuntime(
      true,
      {
        id: 30001,
        title: "Missing Index Episode",
        audio_url: "https://cdn.example/missing-index.mp3",
      },
      "D:/Downloads/podcasts",
    );

    expect(downloadEpisodeMock).not.toHaveBeenCalled();
    expect(setDesktopExportedAudioPathMock).toHaveBeenCalledWith(
      30001,
      "D:/Downloads/podcasts/30001_Missing Index Episode.mp3",
      {
        size: 2048,
        mtimeMs: 88,
        sourceTitle: "Missing Index Episode",
      },
    );
    expect(saveBlobToDesktopPathMock).not.toHaveBeenCalled();
  });

  it("reports incremental desktop download progress before saving the file", async () => {
    const onProgress = vi.fn();
    statDesktopPathMock
      .mockResolvedValueOnce({
        exists: false,
        isDirectory: false,
        size: 0,
        mtimeMs: 0,
      })
      .mockResolvedValueOnce({
        exists: true,
        isDirectory: false,
        size: 5,
        mtimeMs: 10,
      });

    await downloadEpisodeForRuntime(
      true,
      {
        id: 30002,
        title: "Streaming Episode",
        audio_url: "https://cdn.example/streaming.mp3",
      },
      "D:/Downloads/podcasts",
      onProgress,
    );

    expect(onProgress).toHaveBeenCalledWith(2, 5);
    expect(onProgress).toHaveBeenCalledWith(5, 5);
    expect(authFetchMock).not.toHaveBeenCalled();
    expect(downloadPodcastEpisodeToDesktopPathMock).toHaveBeenCalledTimes(1);
    expect(downloadPodcastEpisodeToDesktopPathMock).toHaveBeenCalledWith(
      expect.objectContaining({
        directoryPath: "D:/Downloads/podcasts",
        fileName: "30002_Streaming Episode.mp3",
        url: "https://cdn.example/streaming.mp3",
        headers: undefined,
      }),
      onProgress,
      undefined,
    );
    expect(saveBlobToDesktopPathMock).not.toHaveBeenCalled();
  });

  it("removes both repaired and retained source audio", async () => {
    getDesktopExportedAudioRecordAsyncMock.mockResolvedValue({
      path: "D:/podcasts/42_episode.lumora-repaired.mp3",
      size: 1500,
      mtimeMs: 20,
      updatedAt: "2026-07-27T00:00:00.000Z",
      repair: { sourcePath: "D:/podcasts/42_episode.mp3" },
    });

    await removeOfflineEpisodeForRuntime(true, 42, "https://example/audio.mp3");

    expect(deleteDesktopPathMock).toHaveBeenNthCalledWith(
      1,
      "D:/podcasts/42_episode.lumora-repaired.mp3",
    );
    expect(deleteDesktopPathMock).toHaveBeenNthCalledWith(
      2,
      "D:/podcasts/42_episode.mp3",
    );
    expect(removeDesktopExportedAudioPathMock).toHaveBeenCalledWith(42);
  });

  it("clears repaired downloads together with retained sources", async () => {
    listDesktopExportedAudioRecordsAsyncMock.mockResolvedValue([
      {
        episodeId: 42,
        record: {
          path: "D:/podcasts/42_episode.lumora-repaired.mp3",
          size: 1500,
          mtimeMs: 20,
          updatedAt: "2026-07-27T00:00:00.000Z",
          repair: { sourcePath: "D:/podcasts/42_episode.mp3" },
        },
      },
    ]);

    await clearOfflineForRuntime(true);

    expect(deleteDesktopPathMock).toHaveBeenCalledWith(
      "D:/podcasts/42_episode.lumora-repaired.mp3",
    );
    expect(deleteDesktopPathMock).toHaveBeenCalledWith(
      "D:/podcasts/42_episode.mp3",
    );
    expect(clearDesktopExportedAudioPathsMock).toHaveBeenCalledTimes(1);
  });

  it("sends local profile header for desktop backend-proxy downloads without access token", async () => {
    getAccessTokenMock.mockResolvedValue(null);
    localStorage.setItem(
      "lumoralingo:desktop-local-profile-id",
      "local-profile-1",
    );
    statDesktopPathMock
      .mockResolvedValueOnce({
        exists: false,
        isDirectory: false,
        size: 0,
        mtimeMs: 0,
      })
      .mockResolvedValueOnce({
        exists: true,
        isDirectory: false,
        size: 5,
        mtimeMs: 10,
      });

    await downloadEpisodeForRuntime(
      true,
      {
        id: 30003,
        title: "Proxy Episode",
        audio_url: "https://cdn.example/proxy.mp3",
      },
      "D:/Downloads/podcasts",
      undefined,
      undefined,
      true,
    );

    expect(downloadPodcastEpisodeToDesktopPathMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "http://localhost/api/podcast/episode/30003/download",
        headers: { "X-Lumora-Local-Profile-Id": "local-profile-1" },
      }),
      undefined,
      undefined,
    );
  });
});
