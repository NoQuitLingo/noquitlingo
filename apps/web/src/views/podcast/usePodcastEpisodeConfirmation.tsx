import { useCallback, useEffect, useState } from "react";
import { authService } from "@noquitlingo/api";
import { message } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";

import { useToast } from "../../components/ui";
import { ConfirmDialog } from "../../components/ui/Dialog";
import { getErrorMessage } from "./podcastFeedFormat";
import type { TranscriptConfirmRequest } from "./transcriptActionBehavior";

type DownloadTarget = { id: number; title: string; audio_url: string };
type EpisodeDecision = TranscriptConfirmRequest & {
  download?: DownloadTarget;
  isCurrent: () => boolean;
};

const captureRuntime = () => authService.captureRuntimeGuard();

export function usePodcastEpisodeConfirmation(
  hasDownload: (episode: DownloadTarget) => boolean,
  captureGuard = captureRuntime,
) {
  const { formatMessage } = useI18n();
  const { addToast } = useToast();
  const [action, setAction] = useState<EpisodeDecision | null>(null);
  const [pending, setPending] = useState<EpisodeDecision | null>(null);
  const closeConfirmation = useCallback(() => setAction(null), []);
  const openTranscriptConfirmAction = useCallback(
    (request: TranscriptConfirmRequest) => {
      setAction({ ...request, isCurrent: captureGuard() });
    },
    [captureGuard],
  );
  const confirmDownloadRemoval = useCallback(
    (
      download: DownloadTarget,
      remove: (isCurrent: () => boolean) => Promise<boolean>,
    ) => {
      const isCurrent = captureGuard();
      setAction({
        title: message("podcast:player.download.deleteTitle"),
        message: message("podcast:player.download.deleteMessage", {
          title: download.title,
        }),
        confirmText: message("podcast:feed.download.removeAction"),
        download,
        isCurrent,
        onConfirm: async () => {
          let failure: unknown = { code: "podcast_download_remove_failed" };
          try {
            if (await remove(isCurrent)) return;
          } catch (error) {
            failure = error;
          }
          if (isCurrent()) {
            addToast(
              getErrorMessage(
                failure,
                message("podcast:downloads.removeFailed"),
                "podcast.download.remove",
              ),
              "error",
            );
          }
        },
      });
    },
    [addToast, captureGuard],
  );

  // A download can disappear or restart in another view while we are asking.
  const stale =
    action?.download && pending !== action && !hasDownload(action.download);
  useEffect(() => {
    if (stale) closeConfirmation();
  }, [stale, closeConfirmation]);

  return {
    closeConfirmation,
    openTranscriptConfirmAction,
    confirmDownloadRemoval,
    confirmation: action && !stale && (
      <ConfirmDialog
        isOpen
        title={formatMessage(action.title)}
        message={formatMessage(action.message)}
        confirmText={formatMessage(action.confirmText)}
        confirmVariant={action.download ? "danger" : "primary"}
        confirmDisabled={pending === action}
        onClose={closeConfirmation}
        onConfirm={async () => {
          if (pending === action) return;
          setPending(action);
          try {
            if (action.isCurrent()) await action.onConfirm();
          } finally {
            setPending((current) => (current === action ? null : current));
            setAction((current) => (current === action ? null : current));
          }
        }}
      />
    ),
  };
}
