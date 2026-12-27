import { authService } from "@noquitlingo/api";

/** Full runtime identity, not a provider URL, credential, or 32-bit resource hash. */
export function getPodcastEpisodeOfflineKey(episodeId: number): string | null {
  const scope = authService.getSessionScope();
  return scope && Number.isSafeInteger(episodeId) && episodeId > 0
    ? `/__noquitlingo_offline__/podcast/${encodeURIComponent(scope)}/${episodeId}`
    : null;
}
