import { useCallback, useMemo } from "react";
import { authService } from "@lumoralingo/api";
import { usePodcastAlignmentOffset } from "@lumoralingo/shared";
import { useDownloadStore, type DownloadedEpisode } from "@lumoralingo/store";

import { getScopedPodcastDownload } from "../podcast/downloadScope";

function getSavedOffset(
  download: DownloadedEpisode | undefined,
  transcriptRevision: string | null,
): number | null {
  if (!transcriptRevision || transcriptRevision === "missing") return null;
  const saved = download?.subtitleAlignment;
  return saved &&
    saved.transcriptRevision === transcriptRevision &&
    Number.isFinite(saved.offsetSeconds)
    ? saved.offsetSeconds
    : null;
}

export function useMobilePodcastAlignmentOffset({
  identity,
  manualOffset,
  episodeId,
  scopeKey,
  localPath,
  transcriptRevision,
}: {
  identity: string | null;
  manualOffset: number;
  episodeId: number;
  scopeKey: string | null;
  localPath: string | null;
  transcriptRevision: string | null;
}) {
  const selectDownload = useCallback(
    (state: ReturnType<typeof useDownloadStore.getState>) => {
      if (!scopeKey || !localPath) return undefined;
      const download = getScopedPodcastDownload(
        state.downloads,
        episodeId,
        scopeKey,
      );
      return download?.localPath === localPath ? download : undefined;
    },
    [episodeId, scopeKey, localPath],
  );
  const download = useDownloadStore(selectDownload);
  const downloadedAt = download?.downloadedAt;

  const retainedActions = useMemo(() => {
    if (!scopeKey || !localPath || downloadedAt === undefined) return null;

    const isCurrent = authService.captureLocalAdmissionGuard();
    const target = { episodeId, scopeId: scopeKey, localPath, downloadedAt };
    const save = (offsetSeconds: number | null) => {
      if (!isCurrent()) return;
      const { updateDownloadSubtitleAlignment } = useDownloadStore.getState();
      if (offsetSeconds === null) updateDownloadSubtitleAlignment(target, null);
      else if (identity && transcriptRevision)
        updateDownloadSubtitleAlignment(target, {
          transcriptRevision,
          offsetSeconds,
        });
    };
    return {
      apply: (seconds: number, isSameSource?: () => boolean) => {
        if (!isSameSource || isSameSource()) save(seconds);
      },
      adjust: (delta: number) => {
        const current = getSavedOffset(
          selectDownload(useDownloadStore.getState()),
          transcriptRevision,
        );
        if (current !== null) save(Math.round((current + delta) * 10) / 10);
      },
      clear: () => save(null),
    };
  }, [
    identity,
    scopeKey,
    localPath,
    downloadedAt,
    transcriptRevision,
    episodeId,
    selectDownload,
  ]);

  // Only explicit downloads have a durable audio identity. Keep streams on the
  // existing player-session path, and never overwrite the manual offset.
  const temporary = usePodcastAlignmentOffset(
    retainedActions ? null : identity,
    manualOffset,
  );
  if (!retainedActions) return temporary;

  const saved = identity ? getSavedOffset(download, transcriptRevision) : null;
  return {
    seconds: saved ?? manualOffset,
    isAutomatic: saved !== null,
    ...retainedActions,
  };
}
