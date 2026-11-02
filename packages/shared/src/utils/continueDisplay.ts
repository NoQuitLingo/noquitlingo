type ContinueDisplayRecord = {
  source_type?: string;
  title?: unknown;
  subtitle?: unknown;
  chapter_title?: unknown;
  native_progress_label?: unknown;
};

export type ContinueDisplayFallbacks = {
  continueLearning: string;
  untitled: string;
  pdf?: string;
};

const safeText = (value: unknown, fallback: string) => {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
};

const UUID_TITLE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Legacy uploads may only retain an opaque picker filename as their title.
 * Keep that metadata and identity intact; only the display uses localized copy. */
export const getContentDisplayTitle = (
  record: Pick<ContinueDisplayRecord, "source_type" | "title">,
  fallback: string,
) => {
  const title = safeText(record.title, fallback);
  return record.source_type === "pdf" && UUID_TITLE.test(title)
    ? fallback
    : title;
};

export const getEpubContinueChapterDisplay = (subtitle: unknown) => {
  if (typeof subtitle !== "string") return null;

  const match = subtitle.trim().match(/Chapter\s+\d+:\s*(.+)$/i);
  return match?.[1]?.trim() || null;
};

export const getContinueDisplayText = (
  record: ContinueDisplayRecord,
  fallbacks: ContinueDisplayFallbacks,
) => {
  const sourceTitle = getContentDisplayTitle(
    record,
    record.source_type === "pdf"
      ? fallbacks.pdf || fallbacks.untitled
      : fallbacks.untitled,
  );
  const subtitle = safeText(record.subtitle, fallbacks.continueLearning);
  const nativeProgressLabel = safeText(record.native_progress_label, "");
  const payloadChapterTitle = safeText(record.chapter_title, "");
  const chapterDisplay =
    record.source_type === "epub"
      ? payloadChapterTitle || getEpubContinueChapterDisplay(record.subtitle)
      : null;

  if (
    (record.source_type === "comic" || record.source_type === "pdf") &&
    nativeProgressLabel
  ) {
    return { title: sourceTitle, subtitle: nativeProgressLabel };
  }

  return chapterDisplay
    ? { title: chapterDisplay, subtitle: sourceTitle }
    : { title: sourceTitle, subtitle };
};
