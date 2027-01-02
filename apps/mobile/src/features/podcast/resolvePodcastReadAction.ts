import { authService, type PodcastEpisode } from "@noquitlingo/api";
import { useDownloadStore, useSettingsStore } from "@noquitlingo/store";
import {
  resolvePodcastReadEpisode,
  type SavedPodcastEpisode,
} from "@noquitlingo/shared/local-data";
import { createCacheScope } from "@noquitlingo/shared/client-cache";
import { getInfoAsync } from "expo-file-system/legacy";
import { getActiveMobilePersistenceScope } from "../../lib/persistenceScope";
import { getScopedPodcastDownload } from "./downloadScope";

export async function resolvePodcastReadAction(
  episodeId: number,
  options: {
    allowDownloadedAudio: boolean;
    channelEpisode?: SavedPodcastEpisode;
    signal: AbortSignal;
    expectedScope: string | null;
  },
): Promise<PodcastEpisode> {
  const isCurrent = authService.captureRuntimeGuard();
  const scope = await getActiveMobilePersistenceScope();
  if (
    !scope.accountId ||
    !scope.backendBaseUrl ||
    createCacheScope(scope.backendBaseUrl, scope.accountId) !==
      options.expectedScope
  )
    throw new Error("Podcast action account is unavailable");

  const { episode } = await resolvePodcastReadEpisode(episodeId, {
    intent: options.allowDownloadedAudio ? "play" : "fresh",
    saved: options.channelEpisode,
    scope: options.expectedScope,
    signal: options.signal,
    isCurrent,
    proxyPlaybackEnabled:
      useSettingsStore.getState().podcastProxyPlaybackEnabled,
    readOwned: async () => {
      const download = getScopedPodcastDownload(
        useDownloadStore.getState().downloads,
        episodeId,
        scope.scopeId,
      );
      if (download && (await getInfoAsync(download.localPath)).exists)
        return download.episode;
    },
  });
  return episode;
}
