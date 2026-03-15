import { getCachedAudioUrl } from "../../utils/offline";

export type PodcastAudioUrlSource = "cache" | "remote";

export type ResolvedPodcastAudioSource = {
  audioUrl: string;
  source: PodcastAudioUrlSource;
};

function buildEpisodeProxyCacheKey(episodeId: number): string | null {
  if (!Number.isFinite(episodeId) || episodeId <= 0) {
    return null;
  }
  return `/api/podcast/episode/${episodeId}/download`;
}

function buildEpisodePlaybackUrl(
  episodeId: number,
  remoteAudioUrl: string,
): string {
  return buildEpisodeProxyCacheKey(episodeId) || remoteAudioUrl;
}

export async function resolvePodcastAudioSource(
  episodeId: number,
  remoteAudioUrl: string,
): Promise<ResolvedPodcastAudioSource> {
  if (!remoteAudioUrl) {
    return { audioUrl: "", source: "remote" };
  }

  const cacheKeys: string[] = [];
  const proxyCacheKey = buildEpisodeProxyCacheKey(episodeId);
  if (proxyCacheKey) {
    cacheKeys.push(proxyCacheKey);
  }
  cacheKeys.push(remoteAudioUrl);

  for (const cacheKey of cacheKeys) {
    const cachedUrl = await getCachedAudioUrl(cacheKey);
    if (cachedUrl) {
      return { audioUrl: cachedUrl, source: "cache" };
    }
  }

  return {
    audioUrl: buildEpisodePlaybackUrl(episodeId, remoteAudioUrl),
    source: "remote",
  };
}
