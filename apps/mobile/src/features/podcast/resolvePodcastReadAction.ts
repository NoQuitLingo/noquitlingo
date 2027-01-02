import {
  podcastApi,
  runWithRequestDeadline,
  type PodcastEpisode,
} from "@noquitlingo/api";
import { useDownloadStore, useSettingsStore } from "@noquitlingo/store";
import type { SavedPodcastEpisode } from "@noquitlingo/shared/local-data";
import {
  cacheSafeResourceUrl,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import { getInfoAsync } from "expo-file-system/legacy";
import { getActiveMobilePersistenceScope } from "../../lib/persistenceScope";
import { getScopedPodcastDownload } from "./downloadScope";
import {
  readLocalPodcastPosition,
  withPodcastPosition,
} from "./localPodcastPosition";

// Only stable publisher URLs are reusable without revalidation. Leave IPs,
// internal names, backend URLs and opaque/signed queries to the live owner.
function isReusablePublisherUrl(raw: string, backend: string) {
  if (!/^https:\/\//i.test(raw) || !cacheSafeResourceUrl(raw)) return false;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    if (
      url.hash ||
      host === new URL(backend).hostname.toLowerCase() ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ||
      /\.(?:localhost|local|internal|lan|home|arpa)$/.test(host)
    )
      return false;
    for (const key of url.searchParams.keys()) {
      if (!/^(?:updated|v|version|rss|source|download|utm_[a-z]+)$/i.test(key))
        return false;
    }
    return true;
  } catch {
    return false;
  }
}

function assertActive(signal: AbortSignal) {
  if (signal.aborted)
    throw Object.assign(new Error("Podcast action cancelled"), {
      name: "AbortError",
    });
}

/** Only normal channel Play passes an admitted episode record. Display defaults
 * and untimed previews are not resume observations; new downloads still go live.
 * The caller owns intent/account cancellation and checks it before acting. */
export async function resolvePodcastReadAction(
  episodeId: number,
  options: {
    allowDownloadedAudio: boolean;
    channelEpisode?: SavedPodcastEpisode;
    signal: AbortSignal;
    expectedScope: string | null;
  },
): Promise<PodcastEpisode> {
  return runWithRequestDeadline(
    async (signal) => {
      assertActive(signal);
      const scope = await getActiveMobilePersistenceScope();
      assertActive(signal);
      if (
        !scope.accountId ||
        !scope.backendBaseUrl ||
        createCacheScope(scope.backendBaseUrl, scope.accountId) !==
          options.expectedScope
      ) {
        throw new Error("Podcast action account is unavailable");
      }
      if (options.allowDownloadedAudio) {
        const download = getScopedPodcastDownload(
          useDownloadStore.getState().downloads,
          episodeId,
          scope.scopeId,
        );
        const saved = options.channelEpisode;
        let episode: PodcastEpisode | undefined;
        if (download && (await getInfoAsync(download.localPath)).exists) {
          episode = download.episode;
        } else if (
          saved?.id === episodeId &&
          !useSettingsStore.getState().podcastProxyPlaybackEnabled &&
          isReusablePublisherUrl(saved.audio_url, scope.backendBaseUrl)
        ) {
          const { preview, detail, transcript_available, ...metadata } = saved;
          episode = {
            ...metadata,
            transcript_status: transcript_available ? "completed" : "none",
            position_seconds: 0,
            is_finished: false,
          };
        }
        if (episode) {
          const observed = saved?.id === episodeId ? saved.preview : undefined;
          if (
            observed?.id === episodeId &&
            observed.position_updated_at_ms &&
            observed.position_updated_at_ms > 0
          )
            episode = withPodcastPosition(episode, observed);
          const local = await readLocalPodcastPosition(
            scope.scopeId,
            episodeId,
          );
          assertActive(signal);
          return withPodcastPosition(episode, local);
        }
      }
      assertActive(signal);
      const episode = await podcastApi.getEpisode(episodeId, { signal });
      assertActive(signal);
      if (episode.id !== episodeId || !episode.audio_url) {
        throw new Error("Podcast action metadata is unavailable");
      }
      return episode;
    },
    15_000,
    options.signal,
  );
}
