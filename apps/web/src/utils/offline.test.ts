import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";
import { ensurePodcastAudioRelayAllowed } from "@noquitlingo/shared/client-policy";

const { authFetchMock, resolveApiUrlMock } = vi.hoisted(() => ({
  authFetchMock: vi.fn(),
  resolveApiUrlMock: vi.fn((path: string) => `https://api.example.test${path}`),
}));

vi.mock("@noquitlingo/shared/client-policy", () => ({
  ensurePodcastAudioRelayAllowed: vi.fn(),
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

import {
  clearPodcastCache,
  downloadEpisodeForOffline,
  getOfflineEpisodeIds,
  removeOfflineEpisode,
} from "./offline";
import { getPodcastEpisodeOfflineKey } from "./podcastOfflineIdentity";
import {
  buildScopedCacheName,
  buildScopedStorageKey,
} from "./podcastOfflineScope";
import { LEGACY_ACCESS_TOKEN_KEY } from "../auth/accountProfiles";

describe("downloadEpisodeForOffline", () => {
  function bindAccount(account: string) {
    authService.setSessionScope(account);
    localStorage.setItem(
      LEGACY_ACCESS_TOKEN_KEY,
      `fixture.${btoa(JSON.stringify({ sub: account }))}.signature`,
    );
    return buildScopedStorageKey("offline_episodes");
  }

  it("isolates download indexes and clear targets when runtime profiles share a token subject", async () => {
    const indexA = bindAccount("same-user");
    const cacheA = buildScopedCacheName("podcast-audio-cache");
    localStorage.setItem(indexA, "[42]");
    // Account profile / deployment identity changes without a different JWT sub.
    authService.setSessionScope("another-profile-or-backend-path");
    expect(getOfflineEpisodeIds()).toEqual([]);
    const indexB = buildScopedStorageKey("offline_episodes");
    const cacheB = buildScopedCacheName("podcast-audio-cache");
    expect(indexB).not.toBe(indexA);
    expect(cacheB).not.toBe(cacheA);
    localStorage.setItem(indexB, "[43]");
    await clearPodcastCache();
    expect(caches.delete).toHaveBeenCalledWith(cacheB);
    expect(caches.delete).not.toHaveBeenCalledWith(cacheA);
    expect(localStorage.getItem(indexA)).toBe("[42]");
  });

  it("finishes a delayed removal only in its initiating account", async () => {
    const indexA = bindAccount("account-a");
    localStorage.setItem(indexA, "[42,43]");
    const keyA = getPodcastEpisodeOfflineKey(42);
    let release!: (cache: Cache) => void;
    vi.mocked(caches.open).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = removeOfflineEpisode(42, "https://cdn.test/old-audio");
    const indexB = bindAccount("account-b");
    localStorage.setItem(indexB, "[42,44]");
    release({ delete: cacheDeleteMock } as unknown as Cache);
    expect(await pending).toBe(false);
    expect(cacheDeleteMock).toHaveBeenCalledWith(keyA);
    expect(cacheDeleteMock).not.toHaveBeenCalledWith(
      getPodcastEpisodeOfflineKey(42),
    );
    expect(localStorage.getItem(indexA)).toBe("[43]");
    expect(localStorage.getItem(indexB)).toBe("[42,44]");
  });

  it("does not clear the newly active account index after a delayed cache deletion", async () => {
    const indexA = bindAccount("account-a");
    localStorage.setItem(indexA, "[42]");
    let release!: (deleted: boolean) => void;
    vi.mocked(caches.delete).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = clearPodcastCache();
    const indexB = bindAccount("account-b");
    localStorage.setItem(indexB, "[42,44]");
    release(true);
    expect(await pending).toBe(false);
    expect(localStorage.getItem(indexA)).toBe(null);
    expect(localStorage.getItem(indexB)).toBe("[42,44]");
  });

  it("stores completed audio by runtime scope and episode ID without the signed URL", async () => {
    vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
    authFetchMock
      .mockResolvedValueOnce(
        new Response(null, { headers: { "content-type": "audio/mpeg" } }),
      )
      .mockResolvedValueOnce(
        new Response(new Blob(["audio"]), {
          headers: { "content-type": "audio/mpeg" },
        }),
      );
    await downloadEpisodeForOffline(
      42,
      "https://cdn.test/audio?signature=secret",
      undefined,
      null,
      null,
      true,
    );
    expect(cachePutMock.mock.calls[0][0]).toBe(getPodcastEpisodeOfflineKey(42));
    expect(cachePutMock.mock.calls[0][0]).not.toMatch(
      /secret|signature|cdn.test/,
    );
    const firstKey = getPodcastEpisodeOfflineKey(42);
    authService.setSessionScope("offline-account-b");
    expect(getPodcastEpisodeOfflineKey(42)).not.toBe(firstKey);
  });
  it("does not publish a late body into the next account or a restored A runtime", async () => {
    vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
    let finish!: (blob: Blob) => void;
    const body = vi.fn(
      () =>
        new Promise<Blob>((resolve) => {
          finish = resolve;
        }),
    );
    authFetchMock
      .mockResolvedValueOnce(
        new Response(null, { headers: { "content-type": "audio/mpeg" } }),
      )
      .mockResolvedValueOnce({ ok: true, blob: body });
    const pending = downloadEpisodeForOffline(
      42,
      "https://cdn.test/audio",
      undefined,
      null,
      null,
      true,
    );
    const assertion = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(body).toHaveBeenCalledOnce());
    authService.setSessionScope("offline-account-b");
    authService.setSessionScope("offline-account-a");
    finish(new Blob(["audio"]));
    await assertion;
    expect(cachePutMock).not.toHaveBeenCalled();
    expect(
      [...localStorageStore.keys()].some((key) =>
        key.startsWith("offline_episodes"),
      ),
    ).toBe(false);
  });
  afterEach(() => authService.setSessionScope(null));
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ensurePodcastAudioRelayAllowed)
      .mockReset()
      .mockResolvedValue(false);
    authService.setSessionScope("offline-account-a");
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

  it.each([false, true])(
    "rejects HTTP before starting any transfer (proxy: %s)",
    async (proxyEnabled) => {
      vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(proxyEnabled);
      vi.stubGlobal("fetch", vi.fn());
      await expect(
        downloadEpisodeForOffline(
          42,
          "http://media.example/audio.mp3",
          undefined,
          null,
          null,
          proxyEnabled,
        ),
      ).rejects.toMatchObject({ code: "insecure_audio_source" });
      expect(fetch).not.toHaveBeenCalled();
      expect(authFetchMock).not.toHaveBeenCalled();
    },
  );

  it("does not even probe the publisher when the requested relay is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn());
    await expect(
      downloadEpisodeForOffline(
        42,
        "https://media.example/audio.mp3",
        undefined,
        null,
        null,
        true,
      ),
    ).rejects.toThrow("Podcast audio relay unavailable");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves a policy reason on a bodyless proxy HEAD response without falling back", async () => {
    vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
    vi.stubGlobal("fetch", vi.fn());
    authFetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 422,
        headers: { "X-Podcast-Error-Code": "insecure_audio_source" },
      }),
    );
    await expect(
      downloadEpisodeForOffline(
        42,
        "https://media.example/audio.mp3",
        undefined,
        null,
        null,
        true,
      ),
    ).rejects.toMatchObject({ code: "insecure_audio_source" });
    expect(authFetchMock).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(cachePutMock).not.toHaveBeenCalled();
  });

  it("routes backend proxy web downloads through the active backend with authFetch", async () => {
    vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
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
    vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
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
