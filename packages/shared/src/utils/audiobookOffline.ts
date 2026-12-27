import type { AudiobookBook } from "@noquitlingo/api";
import type { AudioDownloadRecord } from "./audioDownloadManifest";

export type DownloadableAudiobookChapter = {
  track_id: string;
  display_order?: number;
  availability?: "available" | "removed";
  duration_seconds?: number | null;
  start_time_seconds?: number;
  end_time_seconds?: number | null;
};

/** Retain ordering and clipping evidence without duplicating a whole book per file. */
export function audiobookDownloadChapterMetadata(
  chapters: readonly DownloadableAudiobookChapter[],
  chapter: DownloadableAudiobookChapter,
) {
  const ordered = [...chapters]
    .filter((item) => item.availability !== "removed")
    .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
  const index = ordered.findIndex((item) => item.track_id === chapter.track_id);
  return {
    chapterDisplayOrder: chapter.display_order ?? Math.max(0, index),
    durationSeconds: chapter.duration_seconds ?? null,
    startTimeSeconds: chapter.start_time_seconds ?? 0,
    endTimeSeconds: chapter.end_time_seconds ?? null,
    nextTrackId: ordered[index + 1]?.track_id ?? null,
  };
}

export function createOfflineAudiobookBook(
  bookId: string,
  records: readonly AudioDownloadRecord[],
): AudiobookBook | null {
  const ordered = records
    .filter((record) => record.parentId === bookId)
    .sort(
      (a, b) =>
        (a.chapterDisplayOrder ?? a.chapterIndex ?? 0) -
        (b.chapterDisplayOrder ?? b.chapterIndex ?? 0),
    );
  const first = ordered[0];
  if (!first) return null;
  return {
    id: bookId,
    source_kind: "rss",
    title: first.parentTitle,
    author: first.creator,
    language: first.language,
    description: null,
    cover_image_url: first.artworkStorageRef,
    provenance_label: "RSS",
    subscribed: first.subscribed,
    feed_id: null,
    chapters: ordered.map((record, index) => ({
      track_id: record.resourceId,
      track_index: record.chapterIndex ?? index,
      display_order: record.chapterDisplayOrder ?? record.chapterIndex ?? index,
      title: record.title,
      duration_seconds: record.durationSeconds ?? null,
      start_time_seconds: record.startTimeSeconds ?? 0,
      end_time_seconds: record.endTimeSeconds ?? null,
      availability: "available",
      file_size_bytes: record.byteSize,
      mime_type: record.contentType,
      media_revision: record.sourceRevision ?? record.mediaRevision,
      transcript_status: record.transcript ? "ready" : "missing",
    })),
  };
}
