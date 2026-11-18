import { authService, podcastApi } from "@lumoralingo/api";
import {
  InsecurePodcastAudioError,
  isInsecurePodcastAudioError,
} from "@lumoralingo/shared/podcast-media";

const PLAYBACK_TOKEN_BATCH_SIZE = 32;

function buildPodcastDownloadUrl(episodeId: number): string {
  const baseUrl = authService.getBaseUrl().replace(/\/$/, "");
  return `${baseUrl}/api/podcast/episode/${episodeId}/download`;
}

function appendMediaToken(url: string, mediaToken: string): string {
  return `${url}?media_token=${encodeURIComponent(mediaToken)}`;
}

/**
 * Build a URL for the backend podcast audio proxy at
 * `/api/podcast/episode/{id}/download`, including an `access_token` query
 * param so the native player / download manager can authenticate without
 * an Authorization header.
 *
 * Used by streaming playback (`AudioService`) and offline downloads
 * (`DownloadService`) when Podcast Audio Proxy is enabled.
 */
export async function buildPodcastBackendProxyPlaybackUri(
  episodeId: number,
): Promise<string> {
  const url = buildPodcastDownloadUrl(episodeId);

  try {
    const response = await authService.authFetch(
      `/api/podcast/episode/${episodeId}/playback-token`,
    );
    if (
      !response.ok &&
      isInsecurePodcastAudioError(await response.json().catch(() => null))
    )
      throw new InsecurePodcastAudioError();
    if (response.ok) {
      const data = (await response.json().catch(() => null)) as {
        media_token?: unknown;
      } | null;
      const mediaToken =
        typeof data?.media_token === "string" ? data.media_token.trim() : "";
      if (mediaToken) {
        return appendMediaToken(url, mediaToken);
      }
    }
  } catch (error) {
    if (isInsecurePodcastAudioError(error)) throw error;
    // Fall back to the legacy access-token URL so playback still attempts to start.
  }

  if (await authService.isTokenExpired()) {
    await authService.refreshAccessToken().catch(() => null);
  }

  const token = (await authService.getAccessToken())?.trim();
  if (!token) return url;
  return `${url}?token=${encodeURIComponent(token)}`;
}

export async function buildPodcastBackendProxyPlaybackUriMap(
  episodeIds: number[],
): Promise<Map<number, string>> {
  const uniqueEpisodeIds = Array.from(
    new Set(
      episodeIds.filter(
        (episodeId) => Number.isFinite(episodeId) && episodeId > 0,
      ),
    ),
  );
  const urls = new Map<number, string>();
  if (uniqueEpisodeIds.length === 0) return urls;

  for (
    let index = 0;
    index < uniqueEpisodeIds.length;
    index += PLAYBACK_TOKEN_BATCH_SIZE
  ) {
    const batchEpisodeIds = uniqueEpisodeIds.slice(
      index,
      index + PLAYBACK_TOKEN_BATCH_SIZE,
    );
    try {
      const response = await podcastApi.getPlaybackTokens(batchEpisodeIds);
      for (const item of response.tokens || []) {
        const episodeId = Number(item.episode_id);
        const mediaToken =
          typeof item.media_token === "string" ? item.media_token.trim() : "";
        if (!Number.isFinite(episodeId) || episodeId <= 0 || !mediaToken) {
          continue;
        }
        urls.set(
          episodeId,
          appendMediaToken(buildPodcastDownloadUrl(episodeId), mediaToken),
        );
      }
    } catch {
      // Fall back below per episode so one batch failure does not block playback.
    }
  }

  for (const episodeId of uniqueEpisodeIds) {
    if (!urls.has(episodeId)) {
      urls.set(episodeId, await buildPodcastBackendProxyPlaybackUri(episodeId));
    }
  }
  return urls;
}
