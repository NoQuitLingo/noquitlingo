import { playMobileHaptic } from "../../lib/mobileHaptics";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  authService,
  type AudiobookBook,
  type AudiobookChapter,
} from "@lumoralingo/api";
import {
  getAudiobookBackgroundTasks,
  subscribeAudiobookBackgroundTasks,
} from "@lumoralingo/shared/current-activity";

import { useActiveMobilePersistenceScopeKey } from "../../lib/useActiveMobilePersistenceScopeKey";
import {
  audiobookDownloadService,
  subscribeMobileAudiobookDownloads,
} from "../../services/AudiobookDownloadService";
import { audiobookPlaybackService } from "../../services/AudiobookPlaybackService";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import { audiobookDownloadsQueryOptions } from "./audiobookOfflineQueries";

/** Download work remains service-owned when the chapter picker closes. */
export function useAudiobookChapterDownloads(book: AudiobookBook) {
  const supported = book.source_kind === "rss" || book.id.startsWith("rss-");
  const ownerScope = useActiveMobilePersistenceScopeKey();
  const tasks = useSyncExternalStore(
    subscribeAudiobookBackgroundTasks,
    getAudiobookBackgroundTasks,
    getAudiobookBackgroundTasks,
  );
  const query = useQuery({
    ...audiobookDownloadsQueryOptions(book.id),
    enabled: supported,
  });
  const { refetch } = query;
  useEffect(
    () =>
      supported
        ? subscribeMobileAudiobookDownloads(() => {
            void refetch();
          })
        : undefined,
    [refetch, supported],
  );
  const mounted = useRef(false);
  const flights = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const downloaded = useMemo(
    () => new Set((query.data ?? []).map((record) => record.resourceId)),
    [query.data],
  );
  const active = useMemo(
    () =>
      new Map(
        tasks
          .filter(
            (task) =>
              task.ownerScope === ownerScope &&
              task.platform === "mobile" &&
              task.kind === "download" &&
              task.resource.sourceId === book.id,
          )
          .map((task) => [task.resource.id, task]),
      ),
    [book.id, ownerScope, tasks],
  );

  const download = async (chapter: AudiobookChapter, feedback = true) => {
    if (
      !supported ||
      !query.isSuccess ||
      chapter.availability !== "available" ||
      downloaded.has(chapter.track_id) ||
      active.has(chapter.track_id) ||
      flights.current.has(chapter.track_id) ||
      audiobookPlaybackService.getActiveBook() !== book
    )
      return;
    const isCurrentRuntime = authService.captureRuntimeGuard();
    const canPublish = () =>
      mounted.current &&
      isCurrentRuntime() &&
      audiobookPlaybackService.getActiveBook() === book;
    flights.current.add(chapter.track_id);
    setPending(new Set(flights.current));
    setFailed((current) => {
      const next = new Set(current);
      next.delete(chapter.track_id);
      return next;
    });
    try {
      await audiobookDownloadService.downloadChapter({ book, chapter });
      if (canPublish()) {
        if (feedback) playMobileHaptic("complete", canPublish);
        void refetch();
      }
      return true;
    } catch (error) {
      if (!canPublish() || (error as { name?: string })?.name === "AbortError")
        return;
      reportMobileActionFailure(error, {
        operation: "audiobook.download.chapter",
      });
      if (feedback) playMobileHaptic("error", canPublish);
      setFailed((current) => new Set([...current, chapter.track_id]));
      return false;
    } finally {
      flights.current.delete(chapter.track_id);
      if (canPublish()) setPending(new Set(flights.current));
    }
  };

  const downloadAll = async () => {
    if (!supported || !query.isSuccess) return;
    const pending = [...book.chapters]
      .sort((left, right) => left.display_order - right.display_order)
      .filter(
        (chapter) =>
          chapter.availability === "available" &&
          !downloaded.has(chapter.track_id) &&
          !active.has(chapter.track_id),
      );
    if (pending.length === 0) return;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const canPublish = () =>
      mounted.current &&
      runtimeCurrent() &&
      audiobookPlaybackService.getActiveBook() === book;
    let succeeded = 0;
    let failed = 0;
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(2, pending.length) }, async () => {
        while (cursor < pending.length) {
          const result = await download(pending[cursor++], false);
          if (result === true) succeeded++;
          if (result === false) failed++;
        }
      }),
    );
    if (failed > 0) playMobileHaptic("error", canPublish);
    else if (succeeded === pending.length)
      playMobileHaptic("complete", canPublish);
  };

  const removeAll = async () => {
    if (!supported || !query.isSuccess) return;
    if (audiobookPlaybackService.getActiveBook()?.id === book.id)
      await audiobookPlaybackService.stop();
    await audiobookDownloadService.removeBook(book.id);
    await refetch();
  };

  const cancel = async (chapter: AudiobookChapter) => {
    if (
      !active.has(chapter.track_id) ||
      audiobookPlaybackService.getActiveBook() !== book
    )
      return;
    const isCurrentRuntime = authService.captureRuntimeGuard();
    try {
      await audiobookDownloadService.cancel(book.id, chapter.track_id);
    } catch (error) {
      if (!mounted.current || !isCurrentRuntime()) return;
      reportMobileActionFailure(error, {
        operation: "audiobook.download.cancel",
      });
      setFailed((current) => new Set([...current, chapter.track_id]));
    }
  };

  return {
    data: {
      supported,
      downloaded,
      active,
      pending,
      failed,
      ready: query.isSuccess,
      readFailed: query.isError,
    },
    actions: { download, downloadAll, removeAll, cancel, retryRead: refetch },
  };
}
