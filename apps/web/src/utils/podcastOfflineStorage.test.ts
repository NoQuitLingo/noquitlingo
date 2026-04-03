import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  downloadEpisodeMock,
  saveBlobToDesktopPathMock,
  statDesktopPathMock,
  setDesktopExportedAudioPathMock,
  getValidatedDesktopExportedAudioPathMock,
} = vi.hoisted(() => ({
  downloadEpisodeMock: vi.fn(),
  saveBlobToDesktopPathMock: vi.fn(),
  statDesktopPathMock: vi.fn(),
  setDesktopExportedAudioPathMock: vi.fn(),
  getValidatedDesktopExportedAudioPathMock: vi.fn(),
}));

vi.mock("../api/podcast", () => ({
  downloadEpisode: downloadEpisodeMock,
}));

vi.mock("./desktopBridge", () => ({
  saveBlobToDesktopPath: saveBlobToDesktopPathMock,
  statDesktopPath: statDesktopPathMock,
  deleteDesktopPath: vi.fn(),
}));

vi.mock("./desktopAudioLibrary", () => ({
  setDesktopExportedAudioPath: setDesktopExportedAudioPathMock,
  getValidatedDesktopExportedAudioPath:
    getValidatedDesktopExportedAudioPathMock,
  getDesktopExportedAudioPathAsync: vi.fn(),
  listDesktopExportedAudioEpisodeIdsAsync: vi.fn(async () => []),
  listDesktopExportedAudioRecordsAsync: vi.fn(async () => []),
  pruneInvalidDesktopExportedAudioRecords: vi.fn(async () => []),
  removeDesktopExportedAudioPath: vi.fn(async () => undefined),
  clearDesktopExportedAudioPaths: vi.fn(async () => undefined),
}));

vi.mock("./offline", () => ({
  cacheAudioBlob: vi.fn(async () => true),
  clearPodcastCache: vi.fn(async () => true),
  downloadEpisodeForOffline: vi.fn(async () => true),
  getOfflineEpisodeIds: vi.fn(async () => []),
  removeOfflineEpisode: vi.fn(async () => true),
}));

import { downloadEpisodeForRuntime } from "./podcastOfflineStorage";

describe("downloadEpisodeForRuntime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    downloadEpisodeMock.mockResolvedValue(
      new Blob(["audio"], { type: "audio/mpeg" }),
    );
    saveBlobToDesktopPathMock.mockResolvedValue({
      ok: true,
      savedPath: "D:/Downloads/podcasts/ep.mp3",
    });
    statDesktopPathMock.mockResolvedValue({
      exists: true,
      isDirectory: false,
      size: 5,
      mtimeMs: 10,
    });
    setDesktopExportedAudioPathMock.mockResolvedValue(undefined);
    getValidatedDesktopExportedAudioPathMock.mockResolvedValue(null);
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
      },
    );
    expect(saveBlobToDesktopPathMock).not.toHaveBeenCalled();
  });
});
