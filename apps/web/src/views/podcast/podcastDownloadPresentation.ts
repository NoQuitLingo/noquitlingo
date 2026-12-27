import { INSECURE_PODCAST_AUDIO } from "@noquitlingo/shared/podcast-media";
import type { DownloadItemState } from "../../context/podcast/usePodcastDownloadManager";

export function getTerminalDownloadMessage(
  state: DownloadItemState | undefined,
) {
  if (state?.status !== "error") return null;
  if (state.errorCode === INSECURE_PODCAST_AUDIO) {
    return "podcast:audioSecurity.message";
  }
  return state.retryable === false
    ? "podcast:feed.episodeState.downloadFailed"
    : null;
}
