import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  audiobookActivity,
  getAudiobookBackgroundTasks,
  subscribeAudiobookBackgroundTasks,
  useActivitySource,
} from "@lumoralingo/shared/current-activity";

import { audiobookApi, authService } from "@lumoralingo/api";

import { useAudiobookPlayback } from "../context/AudiobookPlaybackContext";
import { getActivityPlatform } from "./platform";
import { getAuthSessionScope, subscribeAuthSessionScope } from "../api/auth";
import { reconcileAudiobookTranscriptionTasks } from "../utils/audiobookBackgroundTasks";

const SOURCE_ID = "web:audiobook-player";
const TASK_SOURCE_ID = "web:audiobook-background-tasks";

export function WebAudiobookActivityBridge() {
  const playback = useAudiobookPlayback();
  const contribution = useMemo(() => {
    if (!playback.book || !playback.chapter) return null;
    return audiobookActivity.playback({
      id: SOURCE_ID,
      platform: getActivityPlatform(),
      bookId: playback.book.id,
      bookTitle: playback.book.title,
      trackId: playback.chapter.track_id,
      trackTitle: playback.chapter.title,
      playback: {
        isPlaying: playback.isPlaying,
        positionSec: playback.positionSeconds,
        durationSec: playback.durationSeconds,
        playbackRate: playback.playbackRate,
      },
    });
  }, [playback]);
  const signature = useMemo(
    () => JSON.stringify(contribution?.state ?? null),
    [contribution?.state],
  );
  const ownerScope = useSyncExternalStore(
    subscribeAuthSessionScope,
    getAuthSessionScope,
    getAuthSessionScope,
  );
  const tasks = useSyncExternalStore(
    subscribeAudiobookBackgroundTasks,
    getAudiobookBackgroundTasks,
    getAudiobookBackgroundTasks,
  );
  const activeTranscriptionBookIds = useMemo(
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
      ),
    [ownerScope, tasks],
  );

  const activeTranscriptionBookKey = activeTranscriptionBookIds.join("\u0000");

  useEffect(() => {
    if (!ownerScope || !activeTranscriptionBookKey) return;
    let cancelled = false;
    const bookIds = activeTranscriptionBookKey.split("\u0000");
    const runtimeIsCurrent = authService.captureRuntimeGuard();
    const refresh = async () => {
      let cursor = 0;
      const worker = async () => {
        while (cursor < bookIds.length) {
          const bookId = bookIds[cursor++];
          try {
            const book = await audiobookApi.getBookDetails(bookId);
            if (
              cancelled ||
              !runtimeIsCurrent() ||
              authService.getSessionScope() !== ownerScope
            ) {
              return;
            }
            reconcileAudiobookTranscriptionTasks(book, ownerScope);
          } catch {
            // Keep the accepted task visible while its authority is unavailable.
          }
        }
      };
      await Promise.all([worker(), worker()]);
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeTranscriptionBookKey, ownerScope]);

  const taskContribution = useMemo(
    () =>
      ownerScope
        ? audiobookActivity.backgroundTasks({
            id: TASK_SOURCE_ID,
            ownerScope,
            platform: getActivityPlatform(),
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
          attention: playback.isPlaying ? "background" : "stale",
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
