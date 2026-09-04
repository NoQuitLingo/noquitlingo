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
};

const safeText = (value: unknown, fallback: string) => {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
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
  const sourceTitle = safeText(record.title, fallbacks.untitled);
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
