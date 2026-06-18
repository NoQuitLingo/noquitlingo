import { authService } from "@lumoralingo/api";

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
  const baseUrl = authService.getBaseUrl().replace(/\/$/, "");
  const url = `${baseUrl}/api/podcast/episode/${episodeId}/download`;

  try {
    const response = await authService.authFetch(
      `/api/podcast/episode/${episodeId}/playback-token`,
    );
    if (response.ok) {
      const data = (await response.json().catch(() => null)) as {
        media_token?: unknown;
      } | null;
      const mediaToken =
        typeof data?.media_token === "string" ? data.media_token.trim() : "";
      if (mediaToken) {
        return `${url}?media_token=${encodeURIComponent(mediaToken)}`;
      }
    }
  } catch {
    // Fall back to the legacy access-token URL so playback still attempts to start.
  }

  if (await authService.isTokenExpired()) {
    await authService.refreshAccessToken().catch(() => null);
  }

  const token = (await authService.getAccessToken())?.trim();
  if (!token) return url;
  return `${url}?token=${encodeURIComponent(token)}`;
}
