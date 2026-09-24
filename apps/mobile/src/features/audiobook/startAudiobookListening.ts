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
  const chapters = [...book.chapters].sort(
    (left, right) => left.display_order - right.display_order,
  );
  const chapter =
    chapters.find(
      (candidate) =>
        candidate.availability === "available" &&
        (trackIndex !== undefined
          ? candidate.track_index === trackIndex
          : candidate.track_id === progress?.trackId),
    ) ?? chapters.find((candidate) => candidate.availability === "available");
  if (!chapter) throw new Error("No playable audiobook chapter");
  await audiobookPlaybackService.playBook({
    book,
    currentTrackId: chapter.track_id,
    playbackRate,
    startPositionSeconds:
      startAt !== undefined
        ? Math.max(0, startAt)
        : progress?.trackId === chapter.track_id && !progress.conflict
          ? progress.positionSeconds
          : 0,
  });
  return isCurrent();
}
