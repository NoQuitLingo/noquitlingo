import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService, podcastApi } from "@noquitlingo/api";
import { ensurePodcastAudioRelayAllowed } from "@noquitlingo/shared/client-policy";
import { getPodcastEpisodeOfflineKey } from "../../utils/podcastOfflineIdentity";

import {
  canUseRealtimeCaptionsForPodcastAudio,
  resolvePodcastAudioSource,
} from "./podcastAudioSource";
import { getCachedAudioUrl } from "../../utils/offline";
import {
  createDesktopLocalMediaUrl,
  createDesktopPodcastMediaUrl,
  releaseDesktopPodcastMediaUrl,
  isDesktopRuntime,
  readDesktopBinaryFile,
  statDesktopPath,
} from "../../utils/desktopBridge";
import { resolveDesktopExportedAudioForPlayback } from "../../utils/desktopAudioLibrary";
import { authFetch } from "../../api/auth";

const download = (path: string) => ({
  path,
  size: 3,
  mtimeMs: 1,
  updatedAt: "2026-12-01T00:00:00Z",
});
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

vi.mock("@noquitlingo/shared/client-policy", () => ({
  ensurePodcastAudioRelayAllowed: vi.fn(),
}));

vi.mock("../../utils/offline", () => ({
  getCachedAudioUrl: vi.fn(),
}));

vi.mock("../../utils/desktopBridge", () => ({
  createDesktopLocalMediaUrl: vi.fn(),
  createDesktopPodcastMediaUrl: vi.fn(),
  releaseDesktopPodcastMediaUrl: vi.fn(),
  isDesktopRuntime: vi.fn(() => false),
  readDesktopBinaryFile: vi.fn(),
  statDesktopPath: vi.fn(),
}));

vi.mock("../../utils/desktopAudioLibrary", () => ({
  resolveDesktopExportedAudioForPlayback: vi.fn(),
}));

vi.mock("../../api/auth", () => ({
  authFetch: vi.fn(),
}));

describe("resolvePodcastAudioUrl", () => {
  afterEach(() => authService.setSessionScope(null));
  it.each([false, true])(
    "rejects an HTTP publisher before proxy or desktop transfer (proxy: %s)",
    async (proxyPlaybackEnabled) => {
      vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(
        proxyPlaybackEnabled,
      );
      vi.mocked(getCachedAudioUrl).mockResolvedValue(null);
      await expect(
        resolvePodcastAudioSource(101, "http://media.example/audio.mp3", {
          proxyPlaybackEnabled,
        }),
      ).rejects.toMatchObject({ code: "insecure_audio_source" });
      expect(createDesktopPodcastMediaUrl).not.toHaveBeenCalled();
      expect(authFetch).not.toHaveBeenCalled();
    },
  );

  it("plays a canonical offline copy even when no provider address was cached", async () => {
    authService.setSessionScope("account-a");
    vi.mocked(getCachedAudioUrl).mockResolvedValueOnce("blob:scoped-local");
    const resolved = await resolvePodcastAudioSource(101, "");
    expect(resolved.audioUrl).toBe("blob:scoped-local");
    expect(getCachedAudioUrl).toHaveBeenCalledExactlyOnceWith(
      getPodcastEpisodeOfflineKey(101),
    );
    expect(authFetch).not.toHaveBeenCalled();
  });
  it("revokes a late object URL after A to B to A instead of returning it to playback", async () => {
    authService.setSessionScope("account-a");
    let finish!: (url: string) => void;
    vi.mocked(getCachedAudioUrl).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const pending = resolvePodcastAudioSource(101, "https://cdn/ep1.mp3");
    const assertion = expect(pending).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await vi.waitFor(() => expect(getCachedAudioUrl).toHaveBeenCalledOnce());
    authService.setSessionScope("account-b");
    authService.setSessionScope("account-a");
    finish("blob:obsolete");
    await assertion;
    expect(revoke).toHaveBeenCalledWith("blob:obsolete");
    revoke.mockRestore();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ensurePodcastAudioRelayAllowed)
      .mockReset()
      .mockResolvedValue(false);
    vi.mocked(getCachedAudioUrl).mockReset();
    vi.mocked(createDesktopLocalMediaUrl).mockResolvedValue(null);
    vi.mocked(createDesktopPodcastMediaUrl).mockReset().mockResolvedValue(null);
    vi.mocked(releaseDesktopPodcastMediaUrl).mockResolvedValue(undefined);
    vi.mocked(isDesktopRuntime).mockReturnValue(false);
    vi.mocked(readDesktopBinaryFile).mockResolvedValue(null);
    vi.mocked(statDesktopPath).mockResolvedValue({
      exists: true,
      isDirectory: false,
      size: 3,
      mtimeMs: 1,
    });
    vi.mocked(resolveDesktopExportedAudioForPlayback).mockResolvedValue(null);
    vi.mocked(authFetch).mockReset();
    vi.stubGlobal("localStorage", localStorageMock);
    localStorageStore.clear();
  });

  it("does not read the entire desktop file when local streaming is unavailable", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(resolveDesktopExportedAudioForPlayback).mockResolvedValue(
      download("C:/Downloads/podcasts/101.mp3"),
    );
    vi.mocked(statDesktopPath).mockResolvedValue({
      exists: true,
      isDirectory: false,
      size: 204 * 1024 * 1024,
      mtimeMs: 1,
    });
    vi.mocked(getCachedAudioUrl).mockResolvedValue(null);

    const resolved = await resolvePodcastAudioSource(
      101,
      "https://cdn/ep1.mp3",
    );

    expect(resolved).toEqual({
      audioUrl: "https://cdn/ep1.mp3",
      source: "remote",
      reason: "desktop-miss-and-cache-miss",
    });
    expect(readDesktopBinaryFile).not.toHaveBeenCalled();
  });

  it("selects a capture-capable desktop transport before playback and releases it", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(createDesktopPodcastMediaUrl).mockResolvedValue(
      "noquitlingo-podcast://audio/owned",
    );
    const resolved = await resolvePodcastAudioSource(
      101,
      "https://publisher.test/episode.mp3",
    );
    expect(resolved.source).toBe("desktop-remote");
    expect(resolved.audioUrl).toBe("noquitlingo-podcast://audio/owned");
    resolved.release?.();
    expect(releaseDesktopPodcastMediaUrl).toHaveBeenCalledWith(
      resolved.audioUrl,
    );
  });

  it("releases a late native capability after an account generation change", async () => {
    authService.setSessionScope("account-a");
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    let finish!: (value: string) => void;
    vi.mocked(createDesktopPodcastMediaUrl).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = resolvePodcastAudioSource(
      101,
      "https://publisher.test/episode.mp3",
    );
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await vi.waitFor(() =>
      expect(createDesktopPodcastMediaUrl).toHaveBeenCalled(),
    );
    authService.setSessionScope("account-b");
    authService.setSessionScope("account-a");
    finish("noquitlingo-podcast://audio/obsolete");
    await rejected;
    expect(releaseDesktopPodcastMediaUrl).toHaveBeenCalledWith(
      "noquitlingo-podcast://audio/obsolete",
    );
  });

  it("keeps the desktop blob fallback for small local audio files", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(resolveDesktopExportedAudioForPlayback).mockResolvedValue(
      download("C:/Downloads/podcasts/101.mp3"),
    );
    vi.mocked(readDesktopBinaryFile).mockResolvedValue({
      fileName: "101.mp3",
      mimeType: "audio/mpeg",
      dataBase64: "AQID",
    });

    const resolved = await resolvePodcastAudioSource(
      101,
      "https://cdn/ep1.mp3",
    );

    expect(resolved.source).toBe("desktop-file");
    expect(resolved.audioUrl.startsWith("blob:")).toBe(true);
    expect(readDesktopBinaryFile).toHaveBeenCalledWith(
      "C:/Downloads/podcasts/101.mp3",
    );
    expect(getCachedAudioUrl).not.toHaveBeenCalled();
  });

  it("uses the desktop local media stream URL when available", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(resolveDesktopExportedAudioForPlayback).mockResolvedValue(
      download("C:/Downloads/podcasts/101_large.mp3"),
    );
    vi.mocked(createDesktopLocalMediaUrl).mockResolvedValue(
      "noquitlingo-media://local-audio/token/101_large.mp3",
    );

    const resolved = await resolvePodcastAudioSource(
      101,
      "https://cdn/ep1.mp3",
    );

    expect(resolved).toEqual({
      audioUrl: "noquitlingo-media://local-audio/token/101_large.mp3",
      source: "desktop-file",
      desktopDownload: download("C:/Downloads/podcasts/101_large.mp3"),
      reason: "desktop-local-stream",
    });
    expect(createDesktopLocalMediaUrl).toHaveBeenCalledWith(
      "C:/Downloads/podcasts/101_large.mp3",
    );
    expect(readDesktopBinaryFile).not.toHaveBeenCalled();
    expect(getCachedAudioUrl).not.toHaveBeenCalled();
  });

  it("decodes a small desktop payload with chunked atob", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(resolveDesktopExportedAudioForPlayback).mockResolvedValue(
      download("C:/Downloads/podcasts/102.mp3"),
    );

    const raw = Buffer.alloc(96_000, 1);
    const dataBase64 = raw.toString("base64");
    vi.mocked(statDesktopPath).mockResolvedValue({
      exists: true,
      isDirectory: false,
      size: raw.length,
      mtimeMs: 1,
    });
    vi.mocked(readDesktopBinaryFile).mockResolvedValue({
      fileName: "102.mp3",
      mimeType: "audio/mpeg",
      dataBase64,
    });

    const nativeAtob = globalThis.atob;
    const atobSpy = vi
      .spyOn(globalThis, "atob")
      .mockImplementation((value: string) => {
        if (value.length > 40_000) {
          throw new Error("atob payload too large");
        }
        return nativeAtob(value);
      });

    try {
      const resolved = await resolvePodcastAudioSource(
        102,
        "https://cdn/ep2.mp3",
      );

      expect(resolved.source).toBe("desktop-file");
      expect(resolved.audioUrl.startsWith("blob:")).toBe(true);
    } finally {
      atobSpy.mockRestore();
    }
  });

  it("normalizes generic desktop binary MIME for mp3 playback", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(resolveDesktopExportedAudioForPlayback).mockResolvedValue(
      download("C:/Downloads/podcasts/103.mp3"),
    );
    vi.mocked(readDesktopBinaryFile).mockResolvedValue({
      fileName: "103.mp3",
      mimeType: "application/octet-stream",
      dataBase64: "AQID",
    });

    let createdBlobType: string | null = null;
    const createObjectUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation((blob: Blob | MediaSource) => {
        if (blob instanceof Blob) {
          createdBlobType = blob.type;
        }
        return "blob:desktop-audio";
      });

    try {
      const resolved = await resolvePodcastAudioSource(
        103,
        "https://cdn/ep3.mp3",
      );

      expect(resolved.source).toBe("desktop-file");
      expect(resolved.audioUrl).toBe("blob:desktop-audio");
      expect(createdBlobType).toBe("audio/mpeg");
    } finally {
      createObjectUrlSpy.mockRestore();
    }
  });

  it("uses episode-proxy cache key before remote URL", async () => {
    vi.mocked(getCachedAudioUrl)
      .mockResolvedValueOnce("blob:cached-proxy")
      .mockResolvedValueOnce("blob:cached-remote");

    const resolved = await resolvePodcastAudioSource(
      101,
      "https://cdn/ep1.mp3",
    );

    expect(resolved.audioUrl).toBe("blob:cached-proxy");
    expect(resolved.source).toBe("cache");
    expect(getCachedAudioUrl).toHaveBeenCalledTimes(1);
    expect(getCachedAudioUrl).toHaveBeenCalledWith(
      "/api/podcast/episode/101/download",
    );
  });

  it("falls back to cache when desktop local-file resolution throws", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(resolveDesktopExportedAudioForPlayback).mockRejectedValue(
      new Error("desktop index missing"),
    );
    vi.mocked(getCachedAudioUrl).mockResolvedValueOnce("blob:cached-proxy");

    const resolved = await resolvePodcastAudioSource(
      101,
      "https://cdn/ep1.mp3",
    );

    expect(resolved.audioUrl).toBe("blob:cached-proxy");
    expect(resolved.source).toBe("cache");
    expect(getCachedAudioUrl).toHaveBeenCalledWith(
      "/api/podcast/episode/101/download",
    );
  });

  it("falls back to remote URL when no cache is found", async () => {
    vi.mocked(getCachedAudioUrl).mockResolvedValue(null);

    const resolved = await resolvePodcastAudioSource(
      101,
      "https://cdn/ep1.mp3",
    );

    expect(resolved.audioUrl).toBe("https://cdn/ep1.mp3");
    expect(resolved.source).toBe("remote");
    expect(getCachedAudioUrl).toHaveBeenNthCalledWith(
      1,
      "/api/podcast/episode/101/download",
    );
    expect(getCachedAudioUrl).toHaveBeenNthCalledWith(2, "https://cdn/ep1.mp3");
  });

  it("falls back to backend proxy playback when enabled", async () => {
    authService.setSessionScope("account-a");
    vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
    vi.mocked(getCachedAudioUrl).mockResolvedValue(null);

    const resolved = await resolvePodcastAudioSource(
      101,
      "https://cdn/ep1.mp3",
      { proxyPlaybackEnabled: true },
    );

    expect(resolved.source).toBe("backend-proxy");
    expect(resolved.audioUrl).toContain("/api/podcast/episode/101/download");
    expect(vi.mocked(getCachedAudioUrl).mock.calls).toEqual([
      [getPodcastEpisodeOfflineKey(101)],
      ["/api/podcast/episode/101/download"],
      ["https://cdn/ep1.mp3"],
    ]);
  });

  it("uses scoped media token for backend proxy playback", async () => {
    authService.setSessionScope("account-a");
    vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
    globalThis.localStorage.setItem("access_token", "short-access-token");
    vi.mocked(getCachedAudioUrl).mockResolvedValue(null);
    vi.mocked(authFetch).mockResolvedValue(
      new Response(JSON.stringify({ media_token: "media-token" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const resolved = await resolvePodcastAudioSource(
      101,
      "https://cdn/ep1.mp3",
      { proxyPlaybackEnabled: true },
    );

    expect(authFetch).toHaveBeenCalledWith(
      "/api/podcast/episode/101/playback-token",
    );
    expect(resolved.source).toBe("backend-proxy");
    expect(resolved.audioUrl).toContain("/api/podcast/episode/101/download");
    expect(resolved.audioUrl).toContain("media_token=media-token");
    expect(resolved.audioUrl).not.toContain("token=short-access-token");
  });

  it("resolves a playlist projection through the episode owner rather than streaming the displayed URL", async () => {
    authService.setSessionScope("account-a");
    const read = vi.spyOn(podcastApi, "getEpisode").mockResolvedValue({
      id: 42,
      audio_url: "https://publisher.test/current.mp3",
      position_seconds: 17,
      position_updated_at_ms: 1234,
    } as never);
    try {
      const result = await resolvePodcastAudioSource(
        42,
        "https://publisher.test/old?token=expired",
        {
          savedProjection: { isCurrent: () => true },
        },
      );
      expect(result.audioUrl).toBe("https://publisher.test/current.mp3");
      expect(result.resume).toMatchObject({
        position_seconds: 17,
        position_updated_at_ms: 1234,
      });
    } finally {
      read.mockRestore();
    }
  });

  it("uses only owned bytes when Local-Only cannot honor the saved relay preference", async () => {
    const options = { proxyPlaybackEnabled: true, localOnly: true };
    vi.mocked(getCachedAudioUrl).mockResolvedValue(null);
    await expect(
      resolvePodcastAudioSource(42, "https://publisher.test/audio", options),
    ).rejects.toThrow("relay unavailable");
    expect(ensurePodcastAudioRelayAllowed).not.toHaveBeenCalled();
    vi.mocked(getCachedAudioUrl).mockResolvedValue("blob:owned");
    expect((await resolvePodcastAudioSource(42, "", options)).audioUrl).toBe(
      "blob:owned",
    );
  });

  it("does not silently bypass relay opt-in when capabilities are unavailable", async () => {
    vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(false);
    await expect(
      resolvePodcastAudioSource(42, "https://publisher.test/episode.mp3", {
        proxyPlaybackEnabled: true,
      }),
    ).rejects.toThrow("relay unavailable");
  });

  it("keeps direct remote playback when proxy playback is disabled", async () => {
    vi.mocked(getCachedAudioUrl).mockResolvedValue(null);

    const resolved = await resolvePodcastAudioSource(
      101,
      "https://cdn/ep1.mp3",
      { proxyPlaybackEnabled: false },
    );

    expect(resolved.audioUrl).toBe("https://cdn/ep1.mp3");
    expect(resolved.source).toBe("remote");
  });
});

describe("canUseRealtimeCaptionsForPodcastAudio", () => {
  it("allows realtime captions for local desktop audio", () => {
    expect(
      canUseRealtimeCaptionsForPodcastAudio(
        "desktop-file",
        "blob:desktop-audio",
      ),
    ).toBe(true);
  });

  it("allows realtime captions for cached audio", () => {
    expect(
      canUseRealtimeCaptionsForPodcastAudio("cache", "blob:cached-audio"),
    ).toBe(true);
  });

  it("allows realtime captions for any blob-backed source", () => {
    expect(
      canUseRealtimeCaptionsForPodcastAudio("remote", "blob:manual-audio"),
    ).toBe(true);
  });

  it("rejects realtime captions for remote podcast streams", () => {
    expect(
      canUseRealtimeCaptionsForPodcastAudio(
        "remote",
        "https://cdn.example.com/audio.mp3",
      ),
    ).toBe(false);
  });
});
