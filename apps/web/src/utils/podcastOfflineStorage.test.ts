import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiPost,
  authService,
  bindPodcastRecordIngestion,
} from "@noquitlingo/api";
import { ensurePodcastAudioRelayAllowed } from "@noquitlingo/shared/client-policy";

vi.mock("@noquitlingo/shared/client-policy", () => ({
  ensurePodcastAudioRelayAllowed: vi.fn(),
}));

vi.mock("../../../../packages/api/src/auth", async (original) => ({
  ...(await original<typeof import("../../../../packages/api/src/auth")>()),
  apiPost: vi.fn(),
}));

const metadataPostMock = vi.mocked(apiPost);

type DesktopAudioRecordRow = {
  episodeId: number;
  record: {
    path: string;
    size: number;
    mtimeMs: number;
    updatedAt: string;
    sourceTitle?: string;
    ownsFile?: boolean;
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
  getDesktopAudioScopeDigest: vi.fn(async () => "a".repeat(64)),
  setDesktopExportedAudioPath: setDesktopExportedAudioPathMock,
  getValidatedDesktopExportedAudioPath:
    getValidatedDesktopExportedAudioPathMock,
  getDesktopExportedAudioRecordAsync: getDesktopExportedAudioRecordAsyncMock,
  getDesktopAudioPathsForRemoval: (record: DesktopAudioRecordRow["record"]) =>
    record.ownsFile === false
      ? []
      : [record.repair?.sourcePath, record.path].filter(Boolean),
  listDesktopExportedAudioEpisodeIdsAsync:
    listDesktopExportedAudioEpisodeIdsAsyncMock,
  listDesktopExportedAudioRecordsAsync:
    listDesktopExportedAudioRecordsAsyncMock,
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
  afterEach(() => authService.setSessionScope(null));
  beforeEach(() => {
    authService.setSessionScope("desktop-offline-storage-fixture");
    vi.clearAllMocks();
    vi.mocked(ensurePodcastAudioRelayAllowed)
      .mockReset()
      .mockResolvedValue(false);
    authFetchMock.mockReset();
    metadataPostMock.mockReset().mockResolvedValue([]);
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
    listDesktopExportedAudioEpisodeIdsAsyncMock
      .mockReset()
      .mockResolvedValue([]);
    listDesktopExportedAudioRecordsAsyncMock.mockReset().mockResolvedValue([]);
    pruneInvalidDesktopExportedAudioRecordsMock.mockResolvedValue([]);
    removeDesktopExportedAudioPathMock.mockResolvedValue(undefined);
    restoreDesktopExportedAudioPathsFromSearchDirectoriesMock.mockResolvedValue(
      [],
    );
  });

  it("restores desktop podcast file indexes when the current index is empty", async () => {
    listDesktopExportedAudioEpisodeIdsAsyncMock.mockResolvedValue([20599]);
    restoreDesktopExportedAudioPathsFromSearchDirectoriesMock.mockResolvedValue(
      [20599],
    );

    const ids = await loadOfflineEpisodeIds(true);

    expect(pruneInvalidDesktopExportedAudioRecordsMock).toHaveBeenCalledTimes(
      1,
    );
    expect(
      restoreDesktopExportedAudioPathsFromSearchDirectoriesMock,
    ).toHaveBeenCalledTimes(1);
    expect(ids).toEqual([20599]);
  });

  it("publishes indexed downloads before optional desktop directory recovery finishes", async () => {
    listDesktopExportedAudioEpisodeIdsAsyncMock.mockResolvedValue([
      20599, 20600,
    ]);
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

    let finishDiscovery!: (ids: number[]) => void;
    restoreDesktopExportedAudioPathsFromSearchDirectoriesMock.mockReturnValueOnce(
      new Promise((resolve) => {
        finishDiscovery = resolve;
      }),
    );
    const onRetained = vi.fn();
    const pending = loadOfflineEpisodeIds(true, { onRetained });

    await vi.waitFor(() => expect(onRetained).toHaveBeenCalledWith([20599]));
    finishDiscovery([20600]);
    expect(await pending).toEqual([20599, 20600]);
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
    metadataPostMock.mockResolvedValueOnce([
      {
        episode: {
          id: 20599,
          title: "Boos, Rivalries and Records: Inside the 2026 Olympics",
        },
      },
    ]);

    const ids = await loadOfflineEpisodeIds(true);

    expect(removeDesktopExportedAudioPathMock).toHaveBeenCalledWith(20599);
    expect(ids).toEqual([]);
  });

  it("validates every indexed download through bounded shared metadata batches", async () => {
    const ids = Array.from({ length: 201 }, (_, index) => index + 1);
    listDesktopExportedAudioEpisodeIdsAsyncMock.mockResolvedValue(ids);
    listDesktopExportedAudioRecordsAsyncMock.mockResolvedValue(
      ids.map((id) => ({
        episodeId: id,
        record: {
          path: `D:/podcasts/${id}_Episode ${id}.mp3`,
          size: 100,
          mtimeMs: 1,
          updatedAt: "now",
        },
      })),
    );
    metadataPostMock.mockImplementation(async (_path, payload) =>
      (payload as { episode_ids: number[] }).episode_ids.map((id) => ({
        episode: { id, title: `Episode ${id}` },
      })),
    );

    await expect(loadOfflineEpisodeIds(true)).resolves.toEqual(ids);

    expect(
      metadataPostMock.mock.calls.map(
        (call) => (call[1] as { episode_ids: number[] }).episode_ids.length,
      ),
    ).toEqual([200, 1]);
    expect(setDesktopExportedAudioPathMock).toHaveBeenCalledTimes(201);
    expect(setDesktopExportedAudioPathMock).toHaveBeenLastCalledWith(
      201,
      "D:/podcasts/201_Episode 201.mp3",
      expect.objectContaining({ sourceTitle: "Episode 201" }),
    );
    expect(removeDesktopExportedAudioPathMock).not.toHaveBeenCalled();
    expect(authFetchMock).not.toHaveBeenCalled();
  });

  it("does not ingest or change download records when a later metadata chunk fails", async () => {
    const ids = Array.from({ length: 201 }, (_, index) => index + 1);
    listDesktopExportedAudioEpisodeIdsAsyncMock.mockResolvedValue(ids);
    listDesktopExportedAudioRecordsAsyncMock.mockResolvedValue(
      ids.map((id) => ({
        episodeId: id,
        record: {
          path: `D:/podcasts/${id}_Episode ${id}.mp3`,
          size: 100,
          mtimeMs: 1,
          updatedAt: "now",
        },
      })),
    );
    metadataPostMock.mockResolvedValueOnce([
      { episode: { id: 1, title: "Episode 1" } },
    ]);
    metadataPostMock.mockRejectedValueOnce(
      new Error("Second chunk unavailable"),
    );
    const ingest = vi.fn();
    const unbind = bindPodcastRecordIngestion(() => ingest);
    try {
      await expect(loadOfflineEpisodeIds(true)).resolves.toEqual(ids);
      expect(metadataPostMock).toHaveBeenCalledTimes(2);
      expect(ingest).not.toHaveBeenCalled();
      expect(setDesktopExportedAudioPathMock).not.toHaveBeenCalled();
      expect(removeDesktopExportedAudioPathMock).not.toHaveBeenCalled();
    } finally {
      unbind();
    }
  });

  it("rejects metadata completion after A to B to A without changing download records", async () => {
    listDesktopExportedAudioRecordsAsyncMock.mockResolvedValue([
      {
        episodeId: 42,
        record: {
          path: "D:/podcasts/42_Episode.mp3",
          size: 100,
          mtimeMs: 1,
          updatedAt: "now",
        },
      },
    ]);
    metadataPostMock.mockImplementationOnce(async () => {
      const scope = authService.getSessionScope();
      authService.setSessionScope("another-account");
      authService.setSessionScope(scope);
      return [{ episode: { id: 42, title: "Obsolete" } }];
    });

    await expect(loadOfflineEpisodeIds(true)).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    expect(setDesktopExportedAudioPathMock).not.toHaveBeenCalled();
    expect(removeDesktopExportedAudioPathMock).not.toHaveBeenCalled();
    expect(
      restoreDesktopExportedAudioPathsFromSearchDirectoriesMock,
    ).not.toHaveBeenCalled();
  });

  it("does not scan or request metadata when offline metadata lookup is disabled", async () => {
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
    restoreDesktopExportedAudioPathsFromSearchDirectoriesMock.mockResolvedValue(
      [20599],
    );
    metadataPostMock.mockResolvedValueOnce([
      { episode: { id: 20599, title: "knowing when to quit" } },
    ]);

    const ids = await loadOfflineEpisodeIds(true, {
      allowBackendMetadataLookup: false,
    });

    expect(authFetchMock).not.toHaveBeenCalled();
    expect(metadataPostMock).not.toHaveBeenCalled();
    expect(listDesktopExportedAudioRecordsAsyncMock).not.toHaveBeenCalled();
    expect(removeDesktopExportedAudioPathMock).not.toHaveBeenCalled();
    expect(
      restoreDesktopExportedAudioPathsFromSearchDirectoriesMock,
    ).not.toHaveBeenCalled();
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
      `D:/Downloads/podcasts/30001_Missing Index Episode.noquitlingo-${"a".repeat(64)}.mp3`,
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
        fileName: `30002_Streaming Episode.noquitlingo-${"a".repeat(64)}.mp3`,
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
      path: "D:/podcasts/42_episode.noquitlingo-repaired.mp3",
      size: 1500,
      mtimeMs: 20,
      updatedAt: "2026-07-27T00:00:00.000Z",
      repair: { sourcePath: "D:/podcasts/42_episode.mp3" },
    });

    await removeOfflineEpisodeForRuntime(true, 42, "https://example/audio.mp3");

    expect(deleteDesktopPathMock).toHaveBeenNthCalledWith(
      1,
      "D:/podcasts/42_episode.mp3",
    );
    expect(deleteDesktopPathMock).toHaveBeenNthCalledWith(
      2,
      "D:/podcasts/42_episode.noquitlingo-repaired.mp3",
    );
    expect(removeDesktopExportedAudioPathMock).toHaveBeenCalledWith(42);
  });

  it("clears repaired downloads together with retained sources", async () => {
    getDesktopExportedAudioRecordAsyncMock.mockResolvedValue({
      path: "D:/podcasts/42_episode.noquitlingo-repaired.mp3",
      size: 1500,
      mtimeMs: 20,
      updatedAt: "2026-07-27T00:00:00.000Z",
      repair: { sourcePath: "D:/podcasts/42_episode.mp3" },
    });
    listDesktopExportedAudioRecordsAsyncMock.mockResolvedValue([
      {
        episodeId: 42,
        record: {
          path: "D:/podcasts/42_episode.noquitlingo-repaired.mp3",
          size: 1500,
          mtimeMs: 20,
          updatedAt: "2026-07-27T00:00:00.000Z",
          repair: { sourcePath: "D:/podcasts/42_episode.mp3" },
        },
      },
    ]);

    await clearOfflineForRuntime(true);

    expect(deleteDesktopPathMock).toHaveBeenCalledWith(
      "D:/podcasts/42_episode.noquitlingo-repaired.mp3",
    );
    expect(deleteDesktopPathMock).toHaveBeenCalledWith(
      "D:/podcasts/42_episode.mp3",
    );
    expect(removeDesktopExportedAudioPathMock).toHaveBeenCalledWith(42);
    expect(clearDesktopExportedAudioPathsMock).not.toHaveBeenCalled();
  });

  it("does not turn a Local-Only proxy preference into a publisher download", async () => {
    statDesktopPathMock.mockResolvedValueOnce({ exists: false });
    await expect(
      downloadEpisodeForRuntime(
        true,
        {
          id: 42,
          title: "Episode",
          audio_url: "https://cdn.example/episode.mp3",
        },
        "D:/Downloads/podcasts",
        undefined,
        undefined,
        true,
        true,
      ),
    ).rejects.toThrow("relay unavailable");
    expect(ensurePodcastAudioRelayAllowed).not.toHaveBeenCalled();
    expect(downloadPodcastEpisodeToDesktopPathMock).not.toHaveBeenCalled();
  });

  it("sends local profile header for desktop backend-proxy downloads without access token", async () => {
    vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
    getAccessTokenMock.mockResolvedValue(null);
    localStorage.setItem(
      "noquitlingo:desktop-local-profile-id",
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
        headers: { "X-NoQuitLingo-Local-Profile-Id": "local-profile-1" },
      }),
      undefined,
      undefined,
    );
  });

  it("does not index a late completed desktop download into a new account", async () => {
    statDesktopPathMock.mockResolvedValueOnce({ exists: false });
    let finish!: (value: unknown) => void;
    downloadPodcastEpisodeToDesktopPathMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = downloadEpisodeForRuntime(
      true,
      { id: 42, title: "Episode", audio_url: "https://example/audio.mp3" },
      "D:/podcasts",
    );
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await vi.waitFor(() =>
      expect(downloadPodcastEpisodeToDesktopPathMock).toHaveBeenCalledOnce(),
    );
    authService.setSessionScope("another-account");
    finish({ ok: true, savedPath: "D:/old-scope.mp3" });
    await rejected;
    expect(setDesktopExportedAudioPathMock).not.toHaveBeenCalled();
    expect(deleteDesktopPathMock).not.toHaveBeenCalled();
  });

  it("retains the indexed repaired asset when retained-source deletion fails", async () => {
    getDesktopExportedAudioRecordAsyncMock.mockResolvedValue({
      path: "D:/repaired.mp3",
      size: 10,
      mtimeMs: 1,
      updatedAt: "now",
      ownsFile: true,
      repair: { sourcePath: "D:/source.mp3" },
    });
    deleteDesktopPathMock.mockResolvedValueOnce(false);
    expect(await removeOfflineEpisodeForRuntime(true, 42, "")).toBe(false);
    expect(deleteDesktopPathMock).toHaveBeenCalledExactlyOnceWith(
      "D:/source.mp3",
    );
    expect(removeDesktopExportedAudioPathMock).not.toHaveBeenCalled();
  });

  it("removes a non-owned link without deleting either its source or repaired audio", async () => {
    getDesktopExportedAudioRecordAsyncMock.mockResolvedValue({
      path: "D:/repaired.mp3",
      size: 10,
      mtimeMs: 1,
      updatedAt: "now",
      ownsFile: false,
      repair: { sourcePath: "D:/source.mp3" },
    });
    expect(await removeOfflineEpisodeForRuntime(true, 42, "")).toBe(true);
    expect(deleteDesktopPathMock).not.toHaveBeenCalled();
    expect(removeDesktopExportedAudioPathMock).toHaveBeenCalledWith(42);
  });

  it("preserves the index when file deletion fails", async () => {
    getDesktopExportedAudioRecordAsyncMock.mockResolvedValue({
      path: "D:/owned.mp3",
      size: 10,
      mtimeMs: 1,
      updatedAt: "now",
    });
    deleteDesktopPathMock.mockResolvedValueOnce(false);
    expect(
      await removeOfflineEpisodeForRuntime(
        true,
        42,
        "https://example/audio.mp3",
      ),
    ).toBe(false);
    expect(removeDesktopExportedAudioPathMock).not.toHaveBeenCalled();
  });

  it("does not clear the new account after an old file deletion resolves", async () => {
    getDesktopExportedAudioRecordAsyncMock.mockResolvedValue({
      path: "D:/owned.mp3",
      size: 10,
      mtimeMs: 1,
      updatedAt: "now",
    });
    let finish!: (value: boolean) => void;
    deleteDesktopPathMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = removeOfflineEpisodeForRuntime(
      true,
      42,
      "https://example/audio.mp3",
    );
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await vi.waitFor(() =>
      expect(deleteDesktopPathMock).toHaveBeenCalledOnce(),
    );
    authService.setSessionScope("another-account");
    finish(true);
    await rejected;
    expect(removeDesktopExportedAudioPathMock).not.toHaveBeenCalled();
    expect(clearDesktopExportedAudioPathsMock).not.toHaveBeenCalled();
  });
});
