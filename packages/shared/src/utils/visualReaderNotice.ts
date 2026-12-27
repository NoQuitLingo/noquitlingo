import { message, type MessageDescriptor } from "@noquitlingo/i18n";

export interface VisualReaderNotice {
  message: MessageDescriptor;
  retryable: boolean;
}

/** Describe task restrictions or failures, never cache provenance. */
export function getVisualReaderNotice({
  sourceType,
  resumeReady,
  revisionChanged = false,
  refreshFailed = false,
  progressFailed = false,
  localSaveFailed = false,
}: {
  sourceType: "pdf" | "comic";
  resumeReady: boolean;
  revisionChanged?: boolean;
  refreshFailed?: boolean;
  progressFailed?: boolean;
  localSaveFailed?: boolean;
}): VisualReaderNotice | null {
  if (revisionChanged)
    return {
      message: message(
        sourceType === "pdf"
          ? "content:pdf.progressRevisionChanged"
          : "content:comic.documentChanged",
      ),
      retryable: true,
    };
  if (localSaveFailed)
    return {
      message: message("content:pageProgress.localSaveFailed"),
      retryable: true,
    };
  // Cached restoration and transient sync failures are not a reading restriction.
  void resumeReady;
  void refreshFailed;
  void progressFailed;
  return null;
}
