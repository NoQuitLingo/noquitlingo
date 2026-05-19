import { describe, expect, it, vi } from "vitest";

vi.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file://cache/",
  createDownloadResumable: vi.fn(),
  getInfoAsync: vi.fn(),
  makeDirectoryAsync: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  authService: {
    getAccessToken: vi.fn(),
    refreshAccessToken: vi.fn(),
  },
}));

import { cacheProtectedCovers } from "./navCoverCache";

const createDeferred = <T,>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((innerResolve) => {
    resolve = innerResolve;
  });
  return { promise, resolve };
};

describe("cacheProtectedCovers", () => {
  it("starts protected cover downloads concurrently up to the configured limit", async () => {
    const urls = ["cover-1", "cover-2", "cover-3", "cover-4"];
    const deferred = urls.map(() => createDeferred<string | null>());
    const cacheOne = vi.fn((url: string) => {
      const index = urls.indexOf(url);
      return deferred[index].promise;
    });

    const task = cacheProtectedCovers({
      urls,
      token: "token",
      cacheScopeKey: "scope",
      concurrency: 2,
      cacheOne,
    });

    await Promise.resolve();

    expect(cacheOne).toHaveBeenCalledTimes(2);
    expect(cacheOne).toHaveBeenNthCalledWith(1, "cover-1", "token", "scope");
    expect(cacheOne).toHaveBeenNthCalledWith(2, "cover-2", "token", "scope");

    deferred[0].resolve("file://cover-1");
    await Promise.resolve();
    expect(cacheOne).toHaveBeenCalledTimes(3);
    expect(cacheOne).toHaveBeenNthCalledWith(3, "cover-3", "token", "scope");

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
