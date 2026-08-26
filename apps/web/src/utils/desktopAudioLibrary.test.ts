import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  statDesktopPathMock,
  isDesktopRuntimeMock,
  listDesktopDirectoryMock,
  getDesktopSystemPathMock,
} = vi.hoisted(() => ({
  statDesktopPathMock: vi.fn(),
  isDesktopRuntimeMock: vi.fn(() => false),
  listDesktopDirectoryMock: vi.fn<
    (directoryPath: string) => Promise<
      Array<{
        name: string;
        path: string;
        isDirectory: boolean;
        size: number;
        mtimeMs: number;
      }>
    >
  >(async () => []),
  getDesktopSystemPathMock: vi.fn<(name: string) => Promise<string | null>>(
    async () => null,
  ),
}));

vi.mock("./desktopBridge", () => ({
  statDesktopPath: statDesktopPathMock,
  isDesktopRuntime: isDesktopRuntimeMock,
  listDesktopDirectory: listDesktopDirectoryMock,
  getDesktopSystemPath: getDesktopSystemPathMock,
}));

vi.mock("./desktopFileSystem", () => ({
  getDesktopAppDataFilePath: vi.fn(async () => null),
  readDesktopJsonFile: vi.fn(async () => null),
  writeDesktopJsonFile: vi.fn(async () => true),
}));

import {
  getDesktopAudioPathsForRemoval,
  getDesktopExportedAudioPath,
  getDesktopExportedAudioRecord,
  getValidatedDesktopExportedAudioPath,
  listDesktopExportedAudioEpisodeIdsAsync,
  registerDesktopRepairedAudio,
  restoreDesktopExportedAudioPathsFromSearchDirectories,
  resolveDesktopExportedAudioPathForPlayback,
  setDesktopExportedAudioPath,
} from "./desktopAudioLibrary";

describe("desktopAudioLibrary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const storage = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
    });
  });

  it("keeps valid records when mtime differs only by fractional milliseconds", async () => {
    const episodeId = 22880;
    const localPath = "D:/Downloads/podcasts/episode.mp3";

    await setDesktopExportedAudioPath(episodeId, localPath, {
      size: 4096,
      mtimeMs: 1234.9,
    });

    statDesktopPathMock.mockResolvedValue({
      exists: true,
      isDirectory: false,
      size: 4096,
      mtimeMs: 1234.9,
    });

    const validated = await getValidatedDesktopExportedAudioPath(episodeId);

    expect(validated).toBe(localPath);
    expect(getDesktopExportedAudioPath(episodeId)).toBe(localPath);
  });

  it("removes indexed podcast download temp files instead of validating them", async () => {
    const episodeId = 21164;
    const tempPath =
      "D:/Downloads/podcasts/21164_Cal Newport.mp3.tmp-podcast-21164-transfer-123";

    await setDesktopExportedAudioPath(episodeId, tempPath, {
      size: 4096,
      mtimeMs: 1234,
    });

    statDesktopPathMock.mockResolvedValue({
      exists: true,
      isDirectory: false,
      size: 4096,
      mtimeMs: 1234,
    });

    const validated = await getValidatedDesktopExportedAudioPath(episodeId);

    expect(validated).toBeNull();
    expect(getDesktopExportedAudioPath(episodeId)).toBeNull();
    expect(statDesktopPathMock).not.toHaveBeenCalled();
  });

  it("switches playback to a validated repaired asset and retains the source for cleanup", async () => {
    const episodeId = 42;
    const sourcePath = "D:/Downloads/podcasts/42_episode.mp3";
    const repairedPath =
      "D:/Downloads/podcasts/42_episode.lumora-repaired.mp3";
    await setDesktopExportedAudioPath(episodeId, sourcePath, {
      size: 1000,
      mtimeMs: 10,
      sourceTitle: "Episode",
    });
    statDesktopPathMock.mockResolvedValue({
      exists: true,
      isDirectory: false,
      size: 1500,
      mtimeMs: 20,
    });

    await registerDesktopRepairedAudio(episodeId, {
      sourcePath,
      repairedPath,
      sourceDurationSeconds: 120,
      repairedDurationSeconds: 119,
      reason: "decode_error_and_duration_mismatch",
      sourceSizeBytes: 1000,
      repairedSizeBytes: 1500,
    });

    expect(getDesktopExportedAudioPath(episodeId)).toBe(repairedPath);
    const record = getDesktopExportedAudioRecord(episodeId);
    expect(record).toEqual(
      expect.objectContaining({
        path: repairedPath,
        size: 1500,
        mtimeMs: 20,
        sourceTitle: "Episode",
        repair: expect.objectContaining({
          sourcePath,
          sourceDurationSeconds: 120,
          repairedDurationSeconds: 119,
          reason: "decode_error_and_duration_mismatch",
        }),
      }),
    );
    expect(getDesktopAudioPathsForRemoval(record!)).toEqual([
      repairedPath,
      sourcePath,
    ]);
  });

  it("rejects a repaired asset for a different indexed source", async () => {
    await setDesktopExportedAudioPath(
      42,
      "D:/Downloads/podcasts/42_episode.mp3",
      { size: 1000, mtimeMs: 10 },
    );

    await expect(
      registerDesktopRepairedAudio(42, {
        sourcePath: "D:/Downloads/podcasts/other.mp3",
        repairedPath:
          "D:/Downloads/podcasts/42_episode.lumora-repaired.mp3",
        sourceDurationSeconds: 120,
        repairedDurationSeconds: 119,
        reason: "duration_mismatch",
        sourceSizeBytes: 1000,
        repairedSizeBytes: 1500,
      }),
    ).rejects.toThrow("source");

    expect(statDesktopPathMock).not.toHaveBeenCalled();
    expect(getDesktopExportedAudioPath(42)).toBe(
      "D:/Downloads/podcasts/42_episode.mp3",
    );
  });

  it("re-indexes local podcast file when scoped map is missing", async () => {
    isDesktopRuntimeMock.mockReturnValue(true);
    getDesktopSystemPathMock.mockResolvedValue("C:/Users/demo/Downloads");

    localStorage.setItem(
      "user_settings",
      JSON.stringify({
        desktopContentDownloadDir: "C:/content/nce-content-download-test",
      }),
    );

    const episodeId = 21190;
    const localPath =
      "C:/content/nce-content-download-test/downloads/podcasts/21190_episode.mp3";
    listDesktopDirectoryMock.mockImplementation(
      async (directoryPath: string) => {
        if (
          directoryPath.includes("nce-content-download-test/downloads/podcasts")
        ) {
          return [
            {
              name: "21190_episode.mp3",
              path: localPath,
              isDirectory: false,
              size: 2048,
              mtimeMs: 5678,
            },
          ];
        }
        return [];
      },
    );

    const resolved =
      await resolveDesktopExportedAudioPathForPlayback(episodeId);

    expect(resolved).toBe(localPath);
    expect(getDesktopExportedAudioPath(episodeId)).toBe(localPath);
  });

  it("does not re-index in-progress podcast download temp files for playback", async () => {
    isDesktopRuntimeMock.mockReturnValue(true);
    getDesktopSystemPathMock.mockResolvedValue("C:/Users/demo/Downloads");

    localStorage.setItem(
      "user_settings",
      JSON.stringify({
        desktopContentDownloadDir: "C:/content/nce-content-download-test",
      }),
    );

    const episodeId = 21164;
    listDesktopDirectoryMock.mockImplementation(async (directoryPath: string) => {
      if (
        directoryPath.includes("nce-content-download-test/downloads/podcasts")
      ) {
        return [
          {
            name: "21164_Cal Newport.mp3.tmp-podcast-21164-transfer-123",
            path: `${directoryPath}/21164_Cal Newport.mp3.tmp-podcast-21164-transfer-123`,
            isDirectory: false,
            size: 2048,
            mtimeMs: 9999,
          },
        ];
      }
      return [];
    });

    const resolved =
      await resolveDesktopExportedAudioPathForPlayback(episodeId);

    expect(resolved).toBeNull();
    expect(getDesktopExportedAudioPath(episodeId)).toBeNull();
  });

  it("restores desktop podcast downloads from the configured directory", async () => {
    isDesktopRuntimeMock.mockReturnValue(true);
    getDesktopSystemPathMock.mockResolvedValue("C:/Users/demo/Downloads");

    localStorage.setItem(
      "user_settings",
      JSON.stringify({
        desktopContentDownloadDir: "C:/content/nce-content-download-test",
      }),
    );

    const localPath =
      "C:/content/nce-content-download-test/downloads/podcasts/20599_knowing when to quit.mp3";
    listDesktopDirectoryMock.mockImplementation(
      async (directoryPath: string) => {
        if (
          directoryPath.includes("nce-content-download-test/downloads/podcasts")
        ) {
          return [
            {
              name: "20599_knowing when to quit.mp3",
              path: localPath,
              isDirectory: false,
              size: 4096,
              mtimeMs: 99,
            },
            {
              name: "AEE 2579 Don't Undermine Your English Listen Today!.mp3",
              path: `${directoryPath}/AEE 2579 Don't Undermine Your English Listen Today!.mp3`,
              isDirectory: false,
              size: 4096,
              mtimeMs: 100,
            },
          ];
        }
        return [];
      },
    );

    const restored = await restoreDesktopExportedAudioPathsFromSearchDirectories({
      resolveExpectedTitles: async () => new Map([[20599, "knowing when to quit"]]),
    });

    expect(restored).toEqual([20599]);
    expect(await listDesktopExportedAudioEpisodeIdsAsync()).toEqual([20599]);
    expect(getDesktopExportedAudioPath(20599)).toBe(localPath);
  });

  it("does not restore local files whose names do not match the current backend episode", async () => {
    isDesktopRuntimeMock.mockReturnValue(true);
    getDesktopSystemPathMock.mockResolvedValue("C:/Users/demo/Downloads");

    localStorage.setItem(
      "user_settings",
      JSON.stringify({
        desktopContentDownloadDir: "C:/content/nce-content-download-test",
      }),
    );

    listDesktopDirectoryMock.mockImplementation(async (directoryPath: string) => {
      if (
        directoryPath.includes("nce-content-download-test/downloads/podcasts")
      ) {
        return [
          {
            name: "20599_knowing when to quit.mp3",
            path: `${directoryPath}/20599_knowing when to quit.mp3`,
            isDirectory: false,
            size: 4096,
            mtimeMs: 99,
          },
        ];
      }
      return [];
    });

    const restored = await restoreDesktopExportedAudioPathsFromSearchDirectories({
      resolveExpectedTitles: async () =>
        new Map([[20599, "Boos, Rivalries and Records: Inside the 2026 Olympics"]]),
    });

    expect(restored).toEqual([]);
    expect(await listDesktopExportedAudioEpisodeIdsAsync()).toEqual([]);
    expect(getDesktopExportedAudioPath(20599)).toBeNull();
  });
});
