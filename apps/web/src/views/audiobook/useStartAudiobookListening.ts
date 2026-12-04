import { useCallback, useEffect, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import { createOfflineAudiobookBook } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";

import {
  getAudiobookBookDetails,
  type AudiobookContentOrigin,
} from "../../api/audiobook";
import { useToast } from "../../components/ui/Toast";
import { useAudiobookPlayback } from "../../context/AudiobookPlaybackContext";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { listAudiobookDownloads } from "../../utils/audiobookDownloads";
import { loadAudiobookProgress } from "../../utils/audiobookProgressPersistence";

export function useStartAudiobookListening() {
  const playback = useAudiobookPlayback();
  const { addToast } = useToast();
  const { t } = useI18n();
  const intent = useRef(0);
  const [resolvingKey, setResolvingKey] = useState<string | null>(null);

  useEffect(
    () => () => {
      intent.current += 1;
    },
    [],
  );

  const start = useCallback(
    async ({
      bookId,
      origin,
      key,
      toggleIfActive = false,
    }: {
      bookId: string;
      origin: AudiobookContentOrigin;
      key: string;
      toggleIfActive?: boolean;
    }) => {
      if (resolvingKey === key) return;
      const contentOrigin = origin === "local" ? "local" : "remote";
      if (
        playback.book?.id === bookId &&
        playback.contentOrigin === contentOrigin &&
        playback.chapter
      ) {
        intent.current += 1;
        if (playback.errorCode === "next_chapter_offline")
          await playback.playNext();
        else if (playback.errorCode) await playback.retry();
        else if (toggleIfActive) playback.toggle();
        else if (!playback.isPlaying && !playback.isLoading)
          await playback.resume();
        return;
      }

      const flight = ++intent.current;
      const isCurrent = authService.captureRuntimeGuard();
      const ownerScope = authService.getSessionScope();
      setResolvingKey(key);
      try {
        const [book, progress] = await Promise.all([
          getAudiobookBookDetails(bookId, origin).catch(async (error) => {
            if (origin === "local") throw error;
            const retained = createOfflineAudiobookBook(
              bookId,
              (await listAudiobookDownloads(ownerScope)).filter(
                (record) => record.parentId === bookId,
              ),
            );
            if (!retained) throw error;
            return retained;
          }),
          ownerScope
            ? loadAudiobookProgress({
                ownerScope,
                bookId,
                origin: contentOrigin,
              })
            : Promise.resolve(null),
        ]);
        if (flight !== intent.current || !isCurrent()) return;
        const playable = book.chapters
          .filter((candidate) => candidate.availability === "available")
          .sort((left, right) => left.display_order - right.display_order);
        // Legacy non-RSS progress may only have a chapter index. The empty
        // server cursor has no timestamp; RSS always needs the stable track ID.
        const savedChapter = progress
          ? playable.find((candidate) =>
              progress.trackId
                ? candidate.track_id === progress.trackId
                : progress.updatedAt &&
                  book.source_kind !== "rss" &&
                  !bookId.startsWith("rss-") &&
                  candidate.track_index === progress.trackIndex,
            )
          : undefined;
        const chapter = savedChapter ?? playable[0];
        if (!chapter) {
          addToast(t("content:audiobook.openFailed"), "error");
          return;
        }
        await playback.playChapter(book, chapter, {
          contentOrigin,
          startPositionSeconds:
            progress && chapter === savedChapter && !progress.conflict
              ? progress.positionSeconds
              : 0,
        });
      } catch (error) {
        if (flight !== intent.current || !isCurrent()) return;
        reportWebActionFailure(error, { operation: "audiobook.play" });
        addToast(t("content:audiobook.playFailed"), "error");
      } finally {
        if (flight === intent.current) setResolvingKey(null);
      }
    },
    [addToast, playback, resolvingKey, t],
  );

  return { playback, resolvingKey, start };
}
