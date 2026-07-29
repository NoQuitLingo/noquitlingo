export type ReadingTocProgressStatus =
  | "not_started"
  | "in_progress"
  | "completed";

export interface ReadingTocProgressSource {
  source_id?: string | null;
  status?: ReadingTocProgressStatus | null;
  sentence_count?: number | null;
  progress_total?: number | null;
  content_progress?: {
    current_index?: number | null;
    total?: number | null;
  } | null;
  reading_progress?: {
    current_index?: number | null;
    total?: number | null;
  } | null;
}

export interface ReadingTocProgressValue {
  status?: ReadingTocProgressStatus | null;
  progressPercent?: number | null;
}

export const buildReadingTocProgressBySourceId = (
  items: readonly ReadingTocProgressSource[],
): Record<string, ReadingTocProgressValue> => {
  const progressBySourceId: Record<string, ReadingTocProgressValue> = {};

  items.forEach((item) => {
    const sourceId = item.source_id?.trim();
    if (!sourceId) return;

    const total = Math.max(
      Number(item.content_progress?.total) || 0,
      Number(item.reading_progress?.total) || 0,
      Number(item.progress_total) || 0,
      Number(item.sentence_count) || 0,
    );
    const current = Math.max(
      Number(item.content_progress?.current_index) || 0,
      Number(item.reading_progress?.current_index) || 0,
    );

    progressBySourceId[sourceId] = {
      status: item.status,
      progressPercent:
        total > 0
          ? Math.round(Math.min(100, Math.max(0, (current / total) * 100)))
          : null,
    };
  });

  return progressBySourceId;
};
