import { beforeEach, describe, expect, it, vi } from "vitest";

const { statDesktopPathMock, isDesktopRuntimeMock } = vi.hoisted(() => ({
  statDesktopPathMock: vi.fn(),
  isDesktopRuntimeMock: vi.fn(() => false),
}));

vi.mock("./desktopBridge", () => ({
  statDesktopPath: statDesktopPathMock,
  isDesktopRuntime: isDesktopRuntimeMock,
}));

vi.mock("./desktopFileSystem", () => ({
  getDesktopAppDataFilePath: vi.fn(async () => null),
  readDesktopJsonFile: vi.fn(async () => null),
  writeDesktopJsonFile: vi.fn(async () => true),
}));

import {
  getDesktopExportedAudioPath,
  getValidatedDesktopExportedAudioPath,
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
});
