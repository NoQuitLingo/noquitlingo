import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";
import {
  getDesktopAppDataFilePath,
  readDesktopJsonFile,
  writeDesktopJsonFile,
} from "./desktopFileSystem";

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
  getDesktopAudioScopeDigest,
  getDesktopExportedAudioPath,
  getDesktopExportedAudioRecord,
  getValidatedDesktopExportedAudioPath,
  listDesktopExportedAudioEpisodeIdsAsync,
  registerDesktopRepairedAudio,
  restoreDesktopExportedAudioPathsFromSearchDirectories,
  resolveDesktopExportedAudioPathForPlayback,
  setDesktopExportedAudioPath,
} from "./desktopAudioLibrary";

let scopeCounter = 0;
function bindAccount(scope: string) {
  authService.setSessionScope(scope);
  localStorage.setItem(
    "access_token",
    `fixture.${btoa(JSON.stringify({ sub: scope }))}.signature`,
  );
}
describe("desktopAudioLibrary", () => {
  afterEach(() => authService.setSessionScope(null));
  beforeEach(() => {
    vi.clearAllMocks();
    isDesktopRuntimeMock.mockReturnValue(false);
    vi.mocked(getDesktopAppDataFilePath).mockResolvedValue(null);
    vi.mocked(readDesktopJsonFile).mockResolvedValue(null);
    vi.mocked(writeDesktopJsonFile).mockResolvedValue(true);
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
    bindAccount(`desktop-audio-fixture-${++scopeCounter}`);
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
    const repairedPath = "D:/Downloads/podcasts/42_episode.lumora-repaired.mp3";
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
        repairedPath: "D:/Downloads/podcasts/42_episode.lumora-repaired.mp3",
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

  it("does not adopt an unindexed file solely from an episode-ID filename", async () => {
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

    expect(resolved).toBeNull();
    expect(getDesktopExportedAudioPath(episodeId)).toBeNull();
    expect(listDesktopDirectoryMock).not.toHaveBeenCalled();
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
    listDesktopDirectoryMock.mockImplementation(
      async (directoryPath: string) => {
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
      },
    );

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

    const restored =
      await restoreDesktopExportedAudioPathsFromSearchDirectories({
        allowLegacyRecovery: true,
        resolveExpectedTitles: async () =>
          new Map([[20599, "knowing when to quit"]]),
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

    listDesktopDirectoryMock.mockImplementation(
      async (directoryPath: string) => {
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
      },
    );

    const restored =
      await restoreDesktopExportedAudioPathsFromSearchDirectories({
        allowLegacyRecovery: true,
        resolveExpectedTitles: async () =>
          new Map([
            [20599, "Boos, Rivalries and Records: Inside the 2026 Olympics"],
          ]),
      });

    expect(restored).toEqual([]);
    expect(await listDesktopExportedAudioEpisodeIdsAsync()).toEqual([]);
    expect(getDesktopExportedAudioPath(20599)).toBeNull();
  });

  it("does not prune the new account after an old stat completes", async () => {
    await setDesktopExportedAudioPath(42, "D:/account-a/42_audio.mp3", {
      size: 100,
      mtimeMs: 1,
    });
    let finish!: (value: unknown) => void;
    statDesktopPathMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = getValidatedDesktopExportedAudioPath(42);
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await vi.waitFor(() => expect(statDesktopPathMock).toHaveBeenCalledOnce());
    bindAccount("desktop-account-b");
    await setDesktopExportedAudioPath(42, "D:/account-b/42_audio.mp3", {
      size: 200,
      mtimeMs: 2,
    });
    finish({ exists: false });
    await rejected;
    expect(getDesktopExportedAudioPath(42)).toBe("D:/account-b/42_audio.mp3");
  });

  it("does not publish a late disk map into a different account's local index", async () => {
    isDesktopRuntimeMock.mockReturnValue(true);
    vi.mocked(getDesktopAppDataFilePath).mockImplementation(
      async (name) => `D:/fixture-app/${name}`,
    );
    let finish!: (value: unknown) => void;
    vi.mocked(readDesktopJsonFile).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = listDesktopExportedAudioEpisodeIdsAsync();
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await vi.waitFor(() => expect(readDesktopJsonFile).toHaveBeenCalledOnce());
    bindAccount("desktop-account-b-disk");
    await setDesktopExportedAudioPath(42, "D:/account-b/42_audio.mp3");
    finish({ 99: "D:/account-a/99_audio.mp3" });
    await rejected;
    expect(getDesktopExportedAudioPath(42)).toBe("D:/account-b/42_audio.mp3");
    expect(getDesktopExportedAudioPath(99)).toBeNull();
  });

  it("serializes index writes and does not replace pending local updates with older disk data", async () => {
    isDesktopRuntimeMock.mockReturnValue(true);
    vi.mocked(getDesktopAppDataFilePath).mockImplementation(
      async (name) => `D:/fixture-app/${name}`,
    );
    let finish!: (value: boolean) => void;
    vi.mocked(writeDesktopJsonFile).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const first = setDesktopExportedAudioPath(1, "D:/account/1_audio.mp3");
    await vi.waitFor(() => expect(writeDesktopJsonFile).toHaveBeenCalledOnce());
    const second = setDesktopExportedAudioPath(2, "D:/account/2_audio.mp3");
    vi.mocked(readDesktopJsonFile).mockResolvedValue({});
    expect(await listDesktopExportedAudioEpisodeIdsAsync()).toEqual([1, 2]);
    expect(writeDesktopJsonFile).toHaveBeenCalledOnce();
    finish(true);
    await Promise.all([first, second]);
    expect(
      Object.keys(
        (
          vi.mocked(writeDesktopJsonFile).mock.calls[1][1] as {
            records: object;
          }
        ).records,
      ),
    ).toEqual(["1", "2"]);
    expect(getDesktopExportedAudioPath(2)).toBe("D:/account/2_audio.mp3");
  });

  it("isolates full runtime identities despite identical legacy token subjects and backend origins", async () => {
    bindAccount("https://backend.example/deploy-a::user-1");
    const token = localStorage.getItem("access_token")!;
    await setDesktopExportedAudioPath(42, "D:/a.mp3");
    const digestA = await getDesktopAudioScopeDigest();
    authService.setSessionScope("https://backend.example/deploy-b::user-1");
    localStorage.setItem("access_token", token);
    expect(getDesktopExportedAudioPath(42)).toBeNull();
    expect(await getDesktopAudioScopeDigest()).not.toBe(digestA);
    await setDesktopExportedAudioPath(42, "D:/b.mp3");
    authService.setSessionScope("https://backend.example/deploy-a::user-1");
    expect(getDesktopExportedAudioPath(42)).toBe("D:/a.mp3");
  });

  it("rejects a disk envelope belonging to another scope and leaves legacy indexes untouched", async () => {
    isDesktopRuntimeMock.mockReturnValue(true);
    vi.mocked(getDesktopAppDataFilePath).mockImplementation(
      async (name) => `D:/fixture/${name}`,
    );
    localStorage.setItem(
      "desktop_exported_audio_map::legacy",
      JSON.stringify({ 42: "D:/legacy.mp3" }),
    );
    vi.mocked(readDesktopJsonFile).mockResolvedValue({
      version: 2,
      scope: "another-account",
      records: { 42: "D:/wrong.mp3" },
    });
    expect(await listDesktopExportedAudioEpisodeIdsAsync()).toEqual([]);
    expect(
      localStorage.getItem("desktop_exported_audio_map::legacy"),
    ).toContain("legacy.mp3");
    expect(vi.mocked(readDesktopJsonFile).mock.calls[0]?.[0]).toMatch(
      /desktop_exported_audio_map_v2_[a-f0-9]{64}\.json$/,
    );
  });

  it("does not automatically associate legacy files or another account's scoped file", async () => {
    isDesktopRuntimeMock.mockReturnValue(true);
    getDesktopSystemPathMock.mockResolvedValue("D:/Downloads");
    listDesktopDirectoryMock.mockResolvedValue([
      {
        name: "42_Episode.mp3",
        path: "D:/42_Episode.mp3",
        isDirectory: false,
        size: 10,
        mtimeMs: 1,
      },
      {
        name: `43_Episode.lumora-${"a".repeat(64)}.mp3`,
        path: `D:/43_Episode.lumora-${"a".repeat(64)}.mp3`,
        isDirectory: false,
        size: 10,
        mtimeMs: 1,
      },
    ]);
    const resolveExpectedTitles = vi.fn(
      async () =>
        new Map([
          [42, "Episode"],
          [43, "Episode"],
        ]),
    );
    expect(
      await restoreDesktopExportedAudioPathsFromSearchDirectories({
        resolveExpectedTitles,
      }),
    ).toEqual([]);
    expect(resolveExpectedTitles).not.toHaveBeenCalled();
    expect(
      await restoreDesktopExportedAudioPathsFromSearchDirectories({
        allowLegacyRecovery: true,
        resolveExpectedTitles,
      }),
    ).toEqual([42]);
    expect(
      getDesktopAudioPathsForRemoval(getDesktopExportedAudioRecord(42)!),
    ).toEqual([]);
    expect(getDesktopExportedAudioPath(43)).toBeNull();
  });

  it("does not accept title-prefix matches during explicit legacy association", async () => {
    isDesktopRuntimeMock.mockReturnValue(true);
    getDesktopSystemPathMock.mockResolvedValue("D:/Downloads");
    listDesktopDirectoryMock.mockResolvedValue([
      {
        name: "42_Episode Extended.mp3",
        path: "D:/42_Episode Extended.mp3",
        isDirectory: false,
        size: 10,
        mtimeMs: 1,
      },
    ]);
    expect(
      await restoreDesktopExportedAudioPathsFromSearchDirectories({
        allowLegacyRecovery: true,
        resolveExpectedTitles: async () => new Map([[42, "Episode"]]),
      }),
    ).toEqual([]);
  });

  it("recovers only the current scope's complete filename automatically", async () => {
    isDesktopRuntimeMock.mockReturnValue(true);
    getDesktopSystemPathMock.mockResolvedValue("D:/Downloads");
    const digest = await getDesktopAudioScopeDigest();
    const fileName = `42_Episode.lumora-${digest}.mp3`;
    listDesktopDirectoryMock.mockResolvedValue([
      {
        name: fileName,
        path: `D:/${fileName}`,
        isDirectory: false,
        size: 10,
        mtimeMs: 1,
      },
    ]);
    expect(
      await restoreDesktopExportedAudioPathsFromSearchDirectories({
        resolveExpectedTitles: async () => new Map([[42, "Episode"]]),
      }),
    ).toEqual([42]);
    expect(
      getDesktopAudioPathsForRemoval(getDesktopExportedAudioRecord(42)!),
    ).toEqual([`D:/${fileName}`]);
  });

  it("discards a legacy metadata response after an A to B to A runtime change", async () => {
    isDesktopRuntimeMock.mockReturnValue(true);
    getDesktopSystemPathMock.mockResolvedValue("D:/Downloads");
    listDesktopDirectoryMock.mockResolvedValue([
      {
        name: "42_Episode.mp3",
        path: "D:/42_Episode.mp3",
        isDirectory: false,
        size: 10,
        mtimeMs: 1,
      },
    ]);
    let finish!: (titles: Map<number, string>) => void;
    const resolveExpectedTitles = vi.fn(
      () =>
        new Promise<Map<number, string>>((resolve) => {
          finish = resolve;
        }),
    );
    const pending = restoreDesktopExportedAudioPathsFromSearchDirectories({
      allowLegacyRecovery: true,
      resolveExpectedTitles,
    });
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await vi.waitFor(() =>
      expect(resolveExpectedTitles).toHaveBeenCalledOnce(),
    );
    const originalScope = authService.getSessionScope();
    authService.setSessionScope("another-account");
    authService.setSessionScope(originalScope);
    finish(new Map([[42, "Episode"]]));
    await rejected;
    expect(getDesktopExportedAudioPath(42)).toBeNull();
  });

  it("rejects writes without a runtime scope instead of using anonymous shared storage", async () => {
    authService.setSessionScope(null);
    expect(() => setDesktopExportedAudioPath(42, "D:/anonymous.mp3")).toThrow();
    expect(getDesktopExportedAudioPath(42)).toBeNull();
  });
});
