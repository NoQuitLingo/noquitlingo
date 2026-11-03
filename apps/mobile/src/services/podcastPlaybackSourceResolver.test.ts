import { describe, expect, it, vi } from "vitest";
import type { PodcastEpisode } from "@lumoralingo/api";
import type { DownloadedEpisode } from "@lumoralingo/store";

import {
  resolvePodcastPlaybackSource,
  resolvePodcastPlaybackSourceMap,
} from "./podcastPlaybackSourceResolver";

const episode = (id: number): PodcastEpisode =>
  ({
    id,
    title: `Episode ${id}`,
    audio_url: `https://cdn.example.com/${id}.mp3`,
  }) as PodcastEpisode;

const downloadedEpisode = (
  item: PodcastEpisode,
  localPath: string,
  scopeId = "account-1",
): DownloadedEpisode => ({
  downloadedAt: 1,
  episode: item,
  localPath,
  scopeId,
  size: 128,
});

describe("podcastPlaybackSourceResolver", () => {
  it("prefers an existing account-scoped download without fetching proxy URLs", async () => {
    const current = episode(1);
    const buildProxyUri = vi.fn();
    const buildProxyUriMap = vi.fn();

    const resolution = await resolvePodcastPlaybackSource({
      dependencies: {
        buildProxyUri,
        buildProxyUriMap,
        getFileInfo: vi.fn().mockResolvedValue({ exists: true }),
      },
      downloadScopeId: "account-1",
      downloads: {
        local: downloadedEpisode(current, "file:///episode-1.mp3"),
      },
      episode: current,
      proxyPlaybackEnabled: true,
      proxyPrefetchEpisodes: [current, episode(2)],
      proxyPlaybackUriMap: new Map(),
    });

    expect(resolution).toEqual({
      kind: "local",
      localAudioUri: "file:///episode-1.mp3",
      uri: "file:///episode-1.mp3",
    });
    expect(buildProxyUri).not.toHaveBeenCalled();
    expect(buildProxyUriMap).not.toHaveBeenCalled();
  });

  it("prefetches proxy URLs for the current native queue and reuses the shared map", async () => {
    const current = episode(1);
    const next = episode(2);
    const sharedProxyUris = new Map<number, string>();
    const buildProxyUriMap = vi.fn().mockResolvedValue(
      new Map([
        [1, "https://proxy.test/1"],
        [2, "https://proxy.test/2"],
      ]),
    );

    const resolution = await resolvePodcastPlaybackSource({
      dependencies: {
        buildProxyUri: vi.fn(),
        buildProxyUriMap,
        getFileInfo: vi.fn().mockResolvedValue({ exists: false }),
      },
      downloadScopeId: "account-1",
      downloads: {},
      episode: current,
      proxyPlaybackEnabled: true,
      proxyPrefetchEpisodes: [current, next, next],
      proxyPlaybackUriMap: sharedProxyUris,
    });

    expect(buildProxyUriMap).toHaveBeenCalledWith([1, 2]);
    expect(resolution).toEqual({
      kind: "proxy",
      localAudioUri: null,
      uri: "https://proxy.test/1",
    });
    expect(sharedProxyUris.get(2)).toBe("https://proxy.test/2");
  });

  it.each([false, true])(
    "rejects HTTP enclosures before networking (proxy: %s)",
    async (proxyPlaybackEnabled) => {
      const current = {
        ...episode(1),
        audio_url: "http://cdn.example.com/1.mp3",
      };
      const buildProxyUri = vi.fn();
      const buildProxyUriMap = vi.fn();
      await expect(
        resolvePodcastPlaybackSource({
          dependencies: { buildProxyUri, buildProxyUriMap },
          downloadScopeId: "account-1",
          downloads: {},
          episode: current,
          proxyPlaybackEnabled,
        }),
      ).rejects.toMatchObject({
        code: "insecure_audio_source",
        recoverable: false,
      });
      expect(buildProxyUri).not.toHaveBeenCalled();
      expect(buildProxyUriMap).not.toHaveBeenCalled();
    },
  );

  it("keeps local files and skips unsupported remote queue items", async () => {
    const local = { ...episode(1), audio_url: "http://cdn.example.com/1.mp3" };
    const remote = { ...episode(2), audio_url: "http://cdn.example.com/2.mp3" };
    const secure = episode(3);
    const buildProxyUriMap = vi.fn();

    const uris = await resolvePodcastPlaybackSourceMap({
      dependencies: {
        buildProxyUriMap,
        getFileInfo: vi.fn().mockResolvedValue({ exists: true }),
      },
      downloadScopeId: "account-1",
      downloads: {
        local: downloadedEpisode(local, "file:///episode-1.mp3"),
      },
      episodes: [local, remote, secure],
      proxyPlaybackEnabled: false,
    });

    expect(buildProxyUriMap).not.toHaveBeenCalled();
    expect(Array.from(uris.entries())).toEqual([
      [1, "file:///episode-1.mp3"],
      [3, secure.audio_url],
    ]);
  });

  it("batch resolves local, cached proxy, and newly fetched proxy sources", async () => {
    const local = episode(1);
    const cachedProxy = episode(2);
    const fetchedProxy = episode(3);
    const proxyPlaybackUriMap = new Map([[2, "https://proxy.test/2"]]);
    const buildProxyUriMap = vi
      .fn()
      .mockResolvedValue(new Map([[3, "https://proxy.test/3"]]));

    const uris = await resolvePodcastPlaybackSourceMap({
      dependencies: {
        buildProxyUri: vi.fn(),
        buildProxyUriMap,
        getFileInfo: vi.fn(async (path: string) => ({
          exists: path === "file:///episode-1.mp3",
        })),
      },
      downloadScopeId: "account-1",
      downloads: {
        local: downloadedEpisode(local, "file:///episode-1.mp3"),
      },
      episodes: [local, cachedProxy, fetchedProxy],
      proxyPlaybackEnabled: true,
      proxyPlaybackUriMap,
    });

    expect(buildProxyUriMap).toHaveBeenCalledWith([3]);
    expect(Array.from(uris.entries())).toEqual([
      [1, "file:///episode-1.mp3"],
      [2, "https://proxy.test/2"],
      [3, "https://proxy.test/3"],
    ]);
    expect(proxyPlaybackUriMap.get(3)).toBe("https://proxy.test/3");
  });
});
