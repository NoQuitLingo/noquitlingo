import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@lumoralingo/api", () => ({
  authService: {
    authFetch: vi.fn(),
    getAccessToken: vi.fn(() => Promise.resolve("access-token")),
    getBaseUrl: vi.fn(() => "https://api.example.com"),
    isTokenExpired: vi.fn(() => Promise.resolve(false)),
    refreshAccessToken: vi.fn(() => Promise.resolve("access-token")),
  },
  podcastApi: {
    getPlaybackTokens: vi.fn(),
  },
}));

import { authService, podcastApi } from "@lumoralingo/api";
import { buildPodcastBackendProxyPlaybackUriMap } from "./podcastProxyUrl";

describe("buildPodcastBackendProxyPlaybackUriMap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("builds proxy URLs from one batch playback-token request", async () => {
    vi.mocked(podcastApi.getPlaybackTokens).mockResolvedValue({
      tokens: [
        { episode_id: 42, media_token: "token-42", expires_in: 43200 },
        { episode_id: 43, media_token: "token-43", expires_in: 43200 },
      ],
    });

    const urls = await buildPodcastBackendProxyPlaybackUriMap([42, 43, 42]);

    expect(podcastApi.getPlaybackTokens).toHaveBeenCalledTimes(1);
    expect(podcastApi.getPlaybackTokens).toHaveBeenCalledWith([42, 43]);
    expect(urls.get(42)).toBe(
      "https://api.example.com/api/podcast/episode/42/download?media_token=token-42",
    );
    expect(urls.get(43)).toBe(
      "https://api.example.com/api/podcast/episode/43/download?media_token=token-43",
    );
  });

  it("splits large queues into backend-sized batch playback-token requests", async () => {
    vi.mocked(podcastApi.getPlaybackTokens).mockImplementation(
      async (episodeIds: number[]) => ({
        tokens: episodeIds.map((episodeId) => ({
          episode_id: episodeId,
          media_token: `token-${episodeId}`,
          expires_in: 43200,
        })),
      }),
    );

    const episodeIds = Array.from({ length: 41 }, (_, index) => index + 1);
    const urls = await buildPodcastBackendProxyPlaybackUriMap(episodeIds);

    expect(podcastApi.getPlaybackTokens).toHaveBeenCalledTimes(2);
    expect(podcastApi.getPlaybackTokens).toHaveBeenNthCalledWith(
      1,
      episodeIds.slice(0, 32),
    );
    expect(podcastApi.getPlaybackTokens).toHaveBeenNthCalledWith(
      2,
      episodeIds.slice(32),
    );
    expect(authService.authFetch).not.toHaveBeenCalled();
    expect(urls.get(1)).toBe(
      "https://api.example.com/api/podcast/episode/1/download?media_token=token-1",
    );
    expect(urls.get(41)).toBe(
      "https://api.example.com/api/podcast/episode/41/download?media_token=token-41",
    );
  });
});
