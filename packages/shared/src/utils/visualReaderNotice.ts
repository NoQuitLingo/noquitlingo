import { message, type MessageDescriptor } from "@lumoralingo/i18n";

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
}: {
  sourceType: "pdf" | "comic";
  resumeReady: boolean;
  revisionChanged?: boolean;
  refreshFailed?: boolean;
  progressFailed?: boolean;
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
  if (!resumeReady)
    return {
      message: message(
        sourceType === "pdf"
          ? "content:pdf.resumePendingPreview"
          : "content:comic.resumePendingPreview",
      ),
      retryable: refreshFailed || progressFailed,
    };
  if (refreshFailed)
    return {
      message: message(
        sourceType === "pdf"
          ? "content:pdf.refreshFailed"
          : "content:comic.refreshFailed",
      ),
      retryable: true,
    };
  return null;
}
