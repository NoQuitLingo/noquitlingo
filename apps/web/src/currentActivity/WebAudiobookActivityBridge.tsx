import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  audiobookActivity,
  getAudiobookBackgroundTasks,
  subscribeAudiobookBackgroundTasks,
  useActivitySource,
} from "@lumoralingo/shared/current-activity";

import {
  audiobookApi,
  authService,
  runWithRequestDeadline,
} from "@lumoralingo/api";
import { useCacheAdmission } from "@lumoralingo/shared";
import {
  audiobookShelfLocalResource,
  getLocalDataRuntime,
} from "@lumoralingo/shared/local-data";

import { useAudiobookPlayback } from "../context/AudiobookPlaybackContext";
import { getActivityPlatform } from "./platform";
import {
  authFetch,
  getAuthSessionScope,
  subscribeAuthSessionScope,
} from "../api/auth";
import { reconcileAudiobookTranscriptionTasks } from "../utils/audiobookBackgroundTasks";
import { getWebClientCache } from "../lib/webClientCache";
import { desktopLocalAudiobookSharesActiveBackend } from "../api/audiobookLocalContent";
import { getDesktopLocalAuthRuntime } from "../utils/desktopLocalAuthRuntime";

const SOURCE_ID = "web:audiobook-player";
const TASK_SOURCE_ID = "web:audiobook-background-tasks";

async function refreshConnectedShelf(
  cache: ReturnType<typeof getWebClientCache>,
  scope: string,
  isCurrent: () => boolean,
) {
  // The device catalog and Local-Only Home bar have different owners.
  if (getDesktopLocalAuthRuntime() !== undefined) return;
  const runtime = getLocalDataRuntime(cache);
  const admission = runtime?.getAdmission();
  if (!runtime || admission?.scope !== scope || !isCurrent()) return;
  const shelf = audiobookShelfLocalResource(authFetch);
  await runtime.requestResourceRefresh(shelf)?.catch(() => undefined);
  if (
    isCurrent() &&
    runtime.getAdmission() === admission &&
    runtime.canSynchronize()
  )
    await runtime.synchronize(shelf, true);
}

export function WebAudiobookActivityBridge() {
  const playback = useAudiobookPlayback();
  const { replaceBook, contentOrigin } = playback;
  const cache = getWebClientCache();
  const admission = useCacheAdmission(cache);
  const polling = useRef(false);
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
    if (!ownerScope || !admission.scope || !activeTranscriptionBookKey) return;
    let cancelled = false;
    const controller = new AbortController();
    const bookIds = activeTranscriptionBookKey.split("\u0000");
    const runtimeIsCurrent = authService.captureRuntimeGuard();
    const admissionCurrent = () =>
      runtimeIsCurrent() &&
      authService.getSessionScope() === ownerScope &&
      cache.getAdmission() === admission;
    const isCurrent = () => !cancelled && admissionCurrent();
    const refresh = async () => {
      // Retain this gate across effect restarts, not just timer ticks.
      if (polling.current) return;
      polling.current = true;
      try {
        let cursor = 0;
        const worker = async () => {
          while (cursor < bookIds.length && isCurrent()) {
            const bookId = bookIds[cursor++];
            try {
              // A retained chapter list can predate the accepted command.
              // Confirm task status from the live owner, not the local snapshot.
              const book = await runWithRequestDeadline(
                (signal) => audiobookApi.fetchBookDetails(bookId, { signal }),
                15_000,
                controller.signal,
              );
              const samePlane =
                contentOrigin !== "local" ||
                (await desktopLocalAudiobookSharesActiveBackend());
              if (!isCurrent()) return;
              // Metadata-only replacement retains the audio element, chapter,
              // cursor and playback ownership. Never replace another local plane.
              if (samePlane) replaceBook(book, contentOrigin);
              const completed = reconcileAudiobookTranscriptionTasks(
                book,
                ownerScope,
              );
              if (completed && admission.scope) {
                // Accepted POST is not completion. Refresh only after a tracked
                // chapter is confirmed ready, within the initiating admission.
                void cache
                  .refreshScope(admission.scope, ["navigation"])
                  .catch(() => {});
                // Task removal retires the polling effect, not this accepted
                // refresh. Keep the admission guard after an older read settles.
                void refreshConnectedShelf(
                  cache,
                  admission.scope,
                  admissionCurrent,
                ).catch(() => undefined);
              }
            } catch {
              // Keep the accepted task visible while its authority is unavailable.
            }
          }
        };
        await Promise.all([worker(), worker()]);
      } finally {
        polling.current = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4_000);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [
    activeTranscriptionBookKey,
    ownerScope,
    cache,
    admission,
    contentOrigin,
    replaceBook,
  ]);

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
