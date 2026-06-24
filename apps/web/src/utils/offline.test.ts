import { beforeEach, describe, expect, it, vi } from "vitest";

const { authFetchMock, resolveApiUrlMock } = vi.hoisted(() => ({
  authFetchMock: vi.fn(),
  resolveApiUrlMock: vi.fn((path: string) => `https://api.example.test${path}`),
}));

vi.mock("../api/auth", () => ({
  authFetch: authFetchMock,
}));

vi.mock("./backendEndpoint", () => ({
  resolveApiUrl: resolveApiUrlMock,
  resolveBackendOrigin: vi.fn(() => "https://api.example.test"),
}));

const cachePutMock = vi.fn();
const cacheDeleteMock = vi.fn();
const cacheMatchMock = vi.fn();

const localStorageStore = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => localStorageStore.get(key) ?? null,
  setItem: (key: string, value: string) => {
    localStorageStore.set(key, value);
  },
  removeItem: (key: string) => {
    localStorageStore.delete(key);
  },
  clear: () => {
    localStorageStore.clear();
  },
} as Storage;

import { downloadEpisodeForOffline } from "./offline";

describe("downloadEpisodeForOffline", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageStore.clear();
    vi.stubGlobal("localStorage", localStorageMock);
    vi.stubGlobal("caches", {
      open: vi.fn(async () => ({
        put: cachePutMock,
        delete: cacheDeleteMock,
        match: cacheMatchMock,
      })),
      delete: vi.fn(),
    });
  });

  it("routes backend proxy web downloads through the active backend with authFetch", async () => {
    authFetchMock.mockImplementation(async (_url, init?: RequestInit) => {
      if (init?.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "content-length": String(6 * 1024 * 1024),
            "content-type": "audio/mpeg",
          },
        });
      }
      return new Response(new Blob(["chunk"], { type: "audio/mpeg" }), {
        status: 206,
        headers: { "content-type": "audio/mpeg" },
      });
    });

    await downloadEpisodeForOffline(
      42,
      "https://cdn.example.test/episode.mp3",
      undefined,
      null,
      null,
      true,
    );

    const proxyUrl = "https://api.example.test/api/podcast/episode/42/download";
    expect(resolveApiUrlMock).toHaveBeenCalledWith(
      "/api/podcast/episode/42/download",
    );
    expect(authFetchMock).toHaveBeenNthCalledWith(1, proxyUrl, {
      method: "HEAD",
      signal: undefined,
    });
    expect(authFetchMock).toHaveBeenNthCalledWith(
      2,
      proxyUrl,
      expect.objectContaining({
        headers: { Range: "bytes=0-3145727" },
        signal: undefined,
      }),
    );
    expect(authFetchMock).toHaveBeenNthCalledWith(
      3,
      proxyUrl,
      expect.objectContaining({
        headers: { Range: "bytes=3145728-6291455" },
        signal: undefined,
      }),
    );
    expect(cachePutMock).toHaveBeenCalledTimes(1);
  });

  it("uses authFetch for backend proxy stream downloads without content length", async () => {
    authFetchMock
      .mockResolvedValueOnce(
        new Response(null, {
          status: 200,
          headers: { "content-type": "audio/mpeg" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Blob(["audio"], { type: "audio/mpeg" }), {
          status: 200,
          headers: { "content-type": "audio/mpeg" },
        }),
      );

    await downloadEpisodeForOffline(
      43,
      "https://cdn.example.test/stream.mp3",
      undefined,
      null,
      null,
      true,
    );

    const proxyUrl = "https://api.example.test/api/podcast/episode/43/download";
    expect(authFetchMock).toHaveBeenNthCalledWith(1, proxyUrl, {
      method: "HEAD",
      signal: undefined,
    });
    expect(authFetchMock).toHaveBeenNthCalledWith(2, proxyUrl, {
      signal: undefined,
    });
    expect(cachePutMock).toHaveBeenCalledTimes(1);
  });
});
