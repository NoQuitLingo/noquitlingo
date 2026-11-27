import { message } from "@lumoralingo/i18n";
import type { NativeNoticeOptions } from "../../components/ui/nativeNotice";
import { getPodcastTranscriptionFailureFeedback } from "../transcription/transcriptionFailureFeedback";

export {
  getPodcastTranscriptionFailureFeedback,
  type TranscriptionFailureFeedback as PodcastTranscriptionFailureFeedback,
} from "../transcription/transcriptionFailureFeedback";

export function getPodcastTranscriptionFailureNotice(
  failure: unknown,
): NativeNoticeOptions {
  const feedback = getPodcastTranscriptionFailureFeedback(failure);
  if (
    feedback.title.id === "errors:transcription.unavailableTitle" ||
    feedback.title.id === "errors:transcription.mobileUnavailableTitle"
  ) {
    return {
      message: message("errors:transcription.unavailableTitle"),
      showIcon: false,
    };
  }
  if (feedback.title.id === "errors:transcription.notStartedTitle") {
    return { message: feedback.title, showIcon: false };
  }
  return { ...feedback, showIcon: false };
}
