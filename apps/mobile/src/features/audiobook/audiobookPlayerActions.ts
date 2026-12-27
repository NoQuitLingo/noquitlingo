import { authService } from "@noquitlingo/api";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { audiobookPlaybackService } from "../../services/AudiobookPlaybackService";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";

export function reportAudiobookPlaybackFailure(
  error: unknown,
  message: string,
) {
  reportMobileActionFailure(error, { operation: "audiobook.playback.start" });
  showNativeNotice({
    message,
    tone: "warning",
    dedupeKey: "audiobook-playback-unavailable",
  });
}

export function retryAudiobookPlayback(failureMessage: string) {
  const isCurrent = authService.captureRuntimeGuard();
  const bookId = audiobookPlaybackService.getSnapshot().activeBookId;
  void audiobookPlaybackService.retry().catch((error) => {
    if (
      isCurrent() &&
      audiobookPlaybackService.getSnapshot().activeBookId === bookId
    ) {
      reportAudiobookPlaybackFailure(error, failureMessage);
    }
  });
}
