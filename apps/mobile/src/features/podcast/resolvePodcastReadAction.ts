import {
  podcastApi,
  runWithRequestDeadline,
  type PodcastEpisode,
} from "@lumoralingo/api";
import { useDownloadStore } from "@lumoralingo/store";
import { getInfoAsync } from "expo-file-system/legacy";
import { getActiveMobilePersistenceScope } from "../../lib/persistenceScope";
import { mobileStorageAsync } from "../../lib/mmkvStorage";
import { getScopedPodcastDownload } from "./downloadScope";
import { createCacheScope } from "@lumoralingo/shared/client-cache";

function assertActive(signal: AbortSignal) {
  if (signal.aborted)
    throw Object.assign(new Error("Podcast action cancelled"), {
      name: "AbortError",
    });
}

/** Read previews never supply playback progress, signed audio URLs, or download
 * metadata. Resolve from the live domain API, or the explicit download owner.
 * The caller owns intent/account cancellation and checks it before acting. */
export async function resolvePodcastReadAction(
  episodeId: number,
  options: {
    allowDownloadedAudio: boolean;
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
        if (download && (await getInfoAsync(download.localPath)).exists) {
          const position = await mobileStorageAsync.getItem(
            ["mobile:podcast:position", scope.scopeId, episodeId].join(":"),
          );
          assertActive(signal);
          const seconds = position == null ? NaN : Number(position);
          const duration = Number(download.episode.duration_seconds);
          // A saved cursor at EOF is a local replay seek, not a completion fact.
          // Never start a local file beyond EOF or manufacture a finished event.
          const resume =
            Number.isFinite(duration) && duration > 0 && seconds >= duration
              ? 0
              : seconds;
          return {
            ...download.episode,
            ...(Number.isFinite(seconds) && seconds >= 0
              ? { position_seconds: resume, is_finished: false }
              : {}),
          };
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
