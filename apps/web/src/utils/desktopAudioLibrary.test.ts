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
  getDesktopExportedAudioPath,
  getValidatedDesktopExportedAudioPath,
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
});
