import { audiobookApi } from "@lumoralingo/api";
import { createOfflineAudiobookBook } from "@lumoralingo/shared";

import { audiobookDownloadService } from "../../services/AudiobookDownloadService";
import { audiobookPlaybackService } from "../../services/AudiobookPlaybackService";
import { audiobookProgressService } from "../../services/AudiobookProgressService";

/** Resolve the same chapter and cursor for Library, Home, and incoming book links. */
export async function startAudiobookListening({
  bookId,
  playbackRate,
  isCurrent = () => true,
  trackIndex,
  startAt,
}: {
  bookId: string;
  playbackRate: number;
  isCurrent?: () => boolean;
  trackIndex?: number;
  startAt?: number;
}): Promise<boolean> {
  const retainedBook = createOfflineAudiobookBook(
    bookId,
    (await audiobookDownloadService.list()).filter(
      (record) => record.parentId === bookId,
    ),
  );
  if (!isCurrent()) return false;
  const [book, progress] = await Promise.all([
    audiobookApi.getBookDetails(bookId).catch((error) => {
      if (retainedBook) return retainedBook;
      throw error;
    }),
    audiobookProgressService.load({ bookId }),
  ]);
  if (!isCurrent()) return false;
  const chapters = book.chapters
    .filter((chapter) => chapter.availability === "available")
    .sort((left, right) => left.display_order - right.display_order);
  // Older local-library cursors can have a saved index without a stable ID.
  // The server's empty cursor has no updatedAt and must start at the first chapter.
  const savedChapter = progress
    ? chapters.find((candidate) =>
        progress.trackId
          ? candidate.track_id === progress.trackId
          : progress.updatedAt &&
            book.source_kind !== "rss" &&
            !bookId.startsWith("rss-") &&
            candidate.track_index === progress.trackIndex,
      )
    : undefined;
  const chapter =
    (trackIndex === undefined
      ? savedChapter
      : chapters.find((candidate) => candidate.track_index === trackIndex)) ??
    chapters[0];
  if (!chapter) throw new Error("No playable audiobook chapter");
  await audiobookPlaybackService.playBook({
    book,
    currentTrackId: chapter.track_id,
    playbackRate,
    // A bookmark is chapter-relative, not the duration of the source file.
    resumeDurationSeconds:
      progress && savedChapter === chapter && !progress.conflict
        ? progress.durationSeconds
        : undefined,
    startPositionSeconds:
      startAt !== undefined
        ? Math.max(0, startAt)
        : progress && savedChapter === chapter && !progress.conflict
          ? progress.positionSeconds
          : 0,
  });
  return isCurrent();
}
