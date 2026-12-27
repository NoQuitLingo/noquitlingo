import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { authService, type PodcastEpisode } from "@noquitlingo/api";
import { message } from "@noquitlingo/i18n";
import { useDownloadStore } from "@noquitlingo/store";

import { showNativeNotice } from "../../components/ui/nativeNotice";
import { downloadService } from "../../services/DownloadService";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import { confirmPodcastDownloadDeletion } from "./downloadDeletion";
import { getScopedPodcastDownload } from "./downloadScope";

const idle: Record<number, boolean> = {};

/** Own the decision for the presenting screen, not the lifetime of the file. */
export function usePodcastDownloadDeletion(
  scopeKey: string | null,
  ownerKey: string | number,
) {
  const requests = useRef(new Map<number, AbortController>());
  const [deletingDownloads, setDeletingDownloads] = useState(idle);
  useLayoutEffect(() => {
    setDeletingDownloads(idle);
    const pending = requests.current;
    return () => {
      for (const controller of pending.values()) controller.abort();
      pending.clear();
    };
  }, [scopeKey, ownerKey]);

  const requestDeletion = useCallback(
    async (
      episode: Pick<PodcastEpisode, "id" | "title">,
      coverUris: readonly (string | undefined)[],
      placeholderUri?: string,
    ) => {
      const { id } = episode;
      const pending = requests.current;
      if (!scopeKey || pending.has(id)) return;
      const readDownload = () =>
        getScopedPodcastDownload(
          useDownloadStore.getState().downloads,
          id,
          scopeKey,
        );
      const target = readDownload();
      if (!target) return;

      const isCurrent = authService.captureRuntimeGuard();
      const controller = new AbortController();
      pending.set(id, controller);
      const unsubscribe = authService.subscribeRuntimeRetirement(() =>
        controller.abort(),
      );
      try {
        await confirmPodcastDownloadDeletion({
          episodeTitle: episode.title || target.episode.title,
          coverUris,
          placeholderUri,
          signal: controller.signal,
          onConfirm: () => {
            if (!isCurrent()) return;
            // Progress and cover repairs replace records. A new download of
            // the same episode, even at the same path, needs its own consent.
            const current = readDownload();
            if (
              !current ||
              current.localPath !== target.localPath ||
              current.downloadedAt !== target.downloadedAt
            )
              return;
            setDeletingDownloads((previous) => ({ ...previous, [id]: true }));
            return downloadService.deleteDownload(id);
          },
        });
      } catch (error) {
        if (controller.signal.aborted || !isCurrent()) return;
        // Normal file errors are already handled by DownloadService.
        reportMobileActionFailure(error, {
          operation: "podcast.download.delete",
        });
        showNativeNotice({
          title: message("podcast:player.download.notRemovedTitle"),
          message: message("podcast:player.download.notRemovedMessage"),
          tone: "warning",
          dedupeKey: `podcast-download-delete-failed:${id}`,
        });
      } finally {
        unsubscribe();
        if (pending.get(id) === controller) {
          pending.delete(id);
          setDeletingDownloads((previous) => {
            if (!previous[id]) return previous;
            const { [id]: _done, ...remaining } = previous;
            return remaining;
          });
        }
      }
    },
    [scopeKey],
  );
  return { requestDeletion, deletingDownloads };
}
