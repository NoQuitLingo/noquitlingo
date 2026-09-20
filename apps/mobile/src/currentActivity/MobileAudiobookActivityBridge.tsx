import { useEffect, useMemo, useSyncExternalStore } from "react";
import { audiobookApi } from "@lumoralingo/api";
import {
  audiobookActivity,
  getAudiobookBackgroundTasks,
  subscribeAudiobookBackgroundTasks,
  useActivitySource,
} from "@lumoralingo/shared/current-activity";

import { useAudiobookPlayback } from "../features/audiobook/useAudiobookPlayback";
import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import { useActiveMobilePersistenceScopeKey } from "../lib/useActiveMobilePersistenceScopeKey";
import { reconcileMobileAudiobookTranscriptionTasks } from "../services/AudiobookBackgroundTaskService";

const SOURCE_ID = "mobile:audiobook-playback";
const TASK_SOURCE_ID = "mobile:audiobook-background-tasks";

export function MobileAudiobookActivityBridge() {
  const playback = useAudiobookPlayback();
  const contribution = useMemo(() => {
    if (
      !playback.activeBookId ||
      !playback.currentTrackId ||
      !playback.currentTrackTitle
    ) {
      return null;
    }
    return audiobookActivity.playback({
      id: SOURCE_ID,
      platform: "mobile",
      bookId: playback.activeBookId,
      bookTitle: playback.bookTitle,
      trackId: playback.currentTrackId,
      trackTitle: playback.currentTrackTitle,
      playback: {
        isPlaying: playback.isAudioPlaying,
        positionSec: Math.max(0, playback.audioPositionMillis / 1000),
        durationSec: Math.max(0, playback.audioDurationMillis / 1000),
        playbackRate: playback.playbackRate,
      },
    });
  }, [playback]);
  const signature = useMemo(
    () => JSON.stringify(contribution?.state ?? null),
    [contribution?.state],
  );
  const ownerScope = useActiveMobilePersistenceScopeKey();
  const tasks = useSyncExternalStore(
    subscribeAudiobookBackgroundTasks,
    getAudiobookBackgroundTasks,
    getAudiobookBackgroundTasks,
  );
  const transcriptionBookIds = useMemo(
    () =>
      Array.from(
        new Set(
          tasks
            .filter(
              (task) =>
                task.ownerScope === ownerScope &&
                task.kind === "transcription" &&
                task.resource.sourceId,
            )
            .map((task) => String(task.resource.sourceId)),
        ),
      ).join("\u0000"),
    [ownerScope, tasks],
  );

  useEffect(() => {
    if (!ownerScope || !transcriptionBookIds) return;
    let cancelled = false;
    const refresh = async () => {
      const bookIds = transcriptionBookIds.split("\u0000");
      let cursor = 0;
      const worker = async () => {
        while (cursor < bookIds.length) {
          const bookId = bookIds[cursor++];
          try {
            const book = await audiobookApi.getBookDetails(bookId);
            const currentScope = await getActiveMobilePersistenceScope();
            if (cancelled || currentScope.scopeId !== ownerScope) return;
            reconcileMobileAudiobookTranscriptionTasks(ownerScope, book);
          } catch {
            // Retain the accepted task while its authority is unavailable.
          }
        }
      };
      await Promise.all([worker(), worker()]);
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 4_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [ownerScope, transcriptionBookIds]);

  const taskContribution = useMemo(
    () =>
      ownerScope
        ? audiobookActivity.backgroundTasks({
            id: TASK_SOURCE_ID,
            ownerScope,
            platform: "mobile",
            tasks,
          })
        : null,
    [ownerScope, tasks],
  );
  const taskSignature = useMemo(
    () => JSON.stringify(taskContribution?.state ?? null),
    [taskContribution?.state],
  );

  useActivitySource(
    SOURCE_ID,
    contribution
      ? {
          contribution,
          role: "companion",
          attention: playback.isAudioPlaying ? "background" : "stale",
          signature,
        }
      : null,
  );
  useActivitySource(
    TASK_SOURCE_ID,
    taskContribution
      ? {
          contribution: taskContribution,
          role: "companion",
          attention: "background",
          signature: taskSignature,
        }
      : null,
  );
  return null;
}
