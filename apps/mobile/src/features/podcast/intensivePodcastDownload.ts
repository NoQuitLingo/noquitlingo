import {
  authService,
  podcastApi,
  runWithRequestDeadline,
  type PodcastEpisode,
} from "@noquitlingo/api";
import { message } from "@noquitlingo/i18n";
import { useDownloadStore } from "@noquitlingo/store";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { downloadService } from "../../services/DownloadService";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import {
  getScopedPodcastActiveDownload,
  getScopedPodcastDownload,
} from "./downloadScope";

/** Save through the normal Downloads owner. Only mobile_upload needs to wait
 * for the file; a failed transfer must not fail a server job or the player. */
export async function downloadIntensivePodcast(
  episode: PodcastEpisode,
  scopeKey: string,
  { refresh = false } = {},
) {
  const current = authService.captureRuntimeGuard();
  try {
    const { downloads, activeDownloads } = useDownloadStore.getState();
    if (
      getScopedPodcastDownload(downloads, episode.id, scopeKey) ||
      getScopedPodcastActiveDownload(activeDownloads, episode.id, scopeKey)
    )
      return;

    // Retained favorites can have display metadata but no media URL.
    const source =
      !refresh && episode.audio_url
        ? episode
        : await runWithRequestDeadline(
            (signal) => podcastApi.getEpisode(episode.id, { signal }),
            15_000,
          );
    if (!current() || source.id !== episode.id) return;
    await downloadService.downloadEpisode(source, false, scopeKey);
  } catch (error) {
    // The download service reports transfer failures itself. This covers
    // preparation failures before a transfer exists.
    if (!current()) return;
    reportMobileActionFailure(error, {
      operation: "podcast.intensive.download",
    });
    showNativeNotice({
      message: message("podcast:player.download.failedNotice"),
      tone: "warning",
      dedupeKey: `podcast-download-failed:${episode.id}`,
    });
  }
}
