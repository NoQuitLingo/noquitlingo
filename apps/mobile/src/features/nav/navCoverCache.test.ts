import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockFs = vi.hoisted(() => ({
  cacheDirectory: "file://cache/",
  createDownloadResumable: vi.fn(),
  deleteAsync: vi.fn(async () => undefined),
  getInfoAsync: vi.fn(async (_uri: string) => ({ exists: false } as const)),
  makeDirectoryAsync: vi.fn(async () => undefined),
  moveAsync: vi.fn(async () => undefined),
}));

vi.mock("expo-file-system/legacy", () => mockFs);

const mockAuth = vi.hoisted(() => ({
  getAccessToken: vi.fn(async () => "token-A" as string | null),
  refreshAccessToken: vi.fn(async () => undefined),
  isTokenExpired: vi.fn(async () => false as boolean),
}));

vi.mock("@lumoralingo/api", () => ({
  authService: mockAuth,
}));

import { cacheProtectedCover, cacheProtectedCovers } from "./navCoverCache";

const createDeferred = <T,>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((innerResolve) => {
    resolve = innerResolve;
  });
  return { promise, resolve };
};

describe("cacheProtectedCovers", () => {
  beforeEach(() => {
    mockFs.createDownloadResumable.mockReset();
    mockFs.deleteAsync.mockReset();
    mockFs.deleteAsync.mockResolvedValue(undefined);
    mockFs.getInfoAsync.mockReset();
    mockFs.getInfoAsync.mockResolvedValue({ exists: false } as never);
    mockFs.makeDirectoryAsync.mockReset();
    mockFs.makeDirectoryAsync.mockResolvedValue(undefined);
    mockFs.moveAsync.mockReset();
    mockFs.moveAsync.mockResolvedValue(undefined);
    mockAuth.getAccessToken.mockReset();
    mockAuth.getAccessToken.mockResolvedValue("token-A");
    mockAuth.refreshAccessToken.mockReset();
    mockAuth.refreshAccessToken.mockResolvedValue(undefined);
    mockAuth.isTokenExpired.mockReset();
    mockAuth.isTokenExpired.mockResolvedValue(false);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("starts protected cover downloads concurrently up to the configured limit", async () => {
    const urls = ["cover-1", "cover-2", "cover-3", "cover-4"];
    const deferred = urls.map(() => createDeferred<string | null>());
    const cacheOne = vi.fn((url: string) => {
      const index = urls.indexOf(url);
      return deferred[index].promise;
    });

    const task = cacheProtectedCovers({
      urls,
      cacheScopeKey: "scope",
      concurrency: 2,
      cacheOne,
    });

    await Promise.resolve();

    expect(cacheOne).toHaveBeenCalledTimes(2);
    expect(cacheOne).toHaveBeenNthCalledWith(1, "cover-1", "scope");
    expect(cacheOne).toHaveBeenNthCalledWith(2, "cover-2", "scope");

    deferred[0].resolve("file://cover-1");
    await Promise.resolve();
    expect(cacheOne).toHaveBeenCalledTimes(3);
    expect(cacheOne).toHaveBeenNthCalledWith(3, "cover-3", "scope");

    deferred[1].resolve("file://cover-2");
    deferred[2].resolve("file://cover-3");
    await Promise.resolve();
    expect(cacheOne).toHaveBeenCalledTimes(4);

    deferred[3].resolve("file://cover-4");
    const result = await task;

    expect(result.localUris).toEqual({
      "cover-1": "file://cover-1",
      "cover-2": "file://cover-2",
      "cover-3": "file://cover-3",
      "cover-4": "file://cover-4",
    });
    expect(Array.from(result.completed)).toEqual(urls);
    expect(Array.from(result.failed)).toEqual([]);
  });
});

describe("cacheProtectedCover (single-url path)", () => {
  beforeEach(() => {
    mockFs.createDownloadResumable.mockReset();
    mockFs.deleteAsync.mockReset();
    mockFs.deleteAsync.mockResolvedValue(undefined);
    mockFs.getInfoAsync.mockReset();
    mockFs.makeDirectoryAsync.mockReset();
    mockFs.makeDirectoryAsync.mockResolvedValue(undefined);
    mockFs.moveAsync.mockReset();
    mockFs.moveAsync.mockResolvedValue(undefined);
    mockAuth.getAccessToken.mockReset();
    mockAuth.refreshAccessToken.mockReset();
    mockAuth.refreshAccessToken.mockResolvedValue(undefined);
    mockAuth.isTokenExpired.mockReset();
    mockAuth.isTokenExpired.mockResolvedValue(false);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const mockHttp = (status: number, persistedBytes: number) => {
    mockFs.createDownloadResumable.mockImplementation(() => ({
      downloadAsync: async () => ({ uri: "file://cache/nav-covers/x.img.tmp", status }),
    }));
    // Track only the temp file as the post-download artifact; the final path
    // existence is decided by moveAsync's success.
    mockFs.getInfoAsync.mockImplementation(async (uri: string) => {
      if (uri.endsWith(".tmp")) {
        return { exists: true, size: persistedBytes } as never;
      }
      // Cache dir exists check + final file (before move) does not exist.
      if (uri.endsWith("nav-covers/")) {
        return { exists: true } as never;
      }
      return { exists: false } as never;
    });
  };

  it("treats a 401 response as failure, deletes the poisoned body, and refreshes the token once", async () => {
    mockAuth.getAccessToken
      .mockResolvedValueOnce("stale-token")
      .mockResolvedValueOnce("fresh-token");

    let calls = 0;
    mockFs.createDownloadResumable.mockImplementation((_url, fileUri, opts) => ({
      downloadAsync: async () => {
        calls += 1;
        return {
          uri: fileUri,
          status: calls === 1 ? 401 : 200,
          headers: { Authorization: (opts as { headers: Record<string, string> }).headers.Authorization },
        };
      },
    }));
    mockFs.getInfoAsync.mockImplementation(async (uri: string) => {
      if (uri.endsWith(".tmp")) {
        // First call after 401 download: file should be the 144-byte error body.
        // Second call after 200 download: a real image.
        return { exists: true, size: calls === 1 ? 144 : 20000 } as never;
      }
      if (uri.endsWith("nav-covers/")) return { exists: true } as never;
      return { exists: false } as never;
    });

    const result = await cacheProtectedCover("https://x/api/content/asset", "scope-1");

    expect(result).toMatch(/^file:\/\/cache\/nav-covers\/.+\.img$/);
    expect(mockAuth.refreshAccessToken).toHaveBeenCalledTimes(1);
    // tmp gets cleared before each attempt (2x) + the 401 cleanup branch (1x).
    expect(mockFs.deleteAsync).toHaveBeenCalled();
    expect(mockFs.moveAsync).toHaveBeenCalledTimes(1);
  });

  it("returns null and never moves a tiny/poisoned response into the cache", async () => {
    mockAuth.getAccessToken.mockResolvedValue("any-token");
    mockHttp(200, 144); // status 200 but suspiciously small body

    const result = await cacheProtectedCover("https://x/api/content/asset", "scope-2");

    expect(result).toBeNull();
    expect(mockFs.moveAsync).not.toHaveBeenCalled();
    // tmp file must be deleted so we never serve a corrupted cover.
    expect(mockFs.deleteAsync).toHaveBeenCalled();
  });

  it("re-downloads instead of returning a poisoned pre-existing cache file", async () => {
    mockAuth.getAccessToken.mockResolvedValue("any-token");

    // First getInfoAsync for the final .img path returns a 144-byte file.
    // After deleteAsync + redownload, the temp .img.tmp returns a real-size image.
    mockFs.getInfoAsync.mockImplementation(async (uri: string) => {
      if (uri.endsWith("nav-covers/")) return { exists: true } as never;
      if (uri.endsWith(".img.tmp")) return { exists: true, size: 20000 } as never;
      // Final .img path: pretend a poisoned file exists.
      return { exists: true, size: 144 } as never;
    });
    mockFs.createDownloadResumable.mockImplementation((_url, fileUri) => ({
      downloadAsync: async () => ({ uri: fileUri, status: 200 }),
    }));

    const result = await cacheProtectedCover("https://x/api/content/asset", "scope-3");

    expect(result).toMatch(/^file:\/\/cache\/nav-covers\/.+\.img$/);
    expect(mockFs.createDownloadResumable).toHaveBeenCalledTimes(1);
    expect(mockFs.moveAsync).toHaveBeenCalledTimes(1);
  });

  it("refreshes an expired token before downloading", async () => {
    mockAuth.isTokenExpired.mockResolvedValue(true);
    mockAuth.getAccessToken.mockResolvedValue("post-refresh-token");
    mockHttp(200, 20000);

    const result = await cacheProtectedCover("https://x/api/content/asset", "scope-4");

    expect(mockAuth.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(result).toMatch(/^file:\/\/cache\/nav-covers\/.+\.img$/);
  });
});
