import { useMemo } from "react";
import { authService } from "@noquitlingo/api";
import { useDownloadStore } from "@noquitlingo/store";

import { getScopedPodcastDownload } from "../podcast/downloadScope";
import type { InlineAudioObservation } from "./useInlineExpoAudioPlayer";

export function usePodcastDownloadPosition({
  episodeId,
  scopeKey,
  localPath,
  sessionKey,
}: {
  episodeId: number;
  scopeKey: string | null;
  localPath: string | null;
  sessionKey: string;
}) {
  const episode = useDownloadStore((state) => {
    if (!scopeKey || !localPath) return undefined;
    const download = getScopedPodcastDownload(
      state.downloads,
      episodeId,
      scopeKey,
    );
    return download?.localPath === localPath ? download.episode : undefined;
  });
  const position = episode?.position_seconds ?? 0;
  // Let the audio player check EOF against the file it actually loads. A
  // completed episode can still have a valid cursor from a partial replay.
  const initialPositionSeconds =
    Number.isFinite(position) && position > 0 ? position : 0;

  const savePosition = useMemo(() => {
    if (!scopeKey || !localPath) return undefined;
    const isCurrent = authService.captureLocalAdmissionGuard();
    return (observation: InlineAudioObservation, finished: boolean) => {
      if (!isCurrent() || observation.sessionKey !== sessionKey) return;
      const { positionSeconds, durationSeconds } = observation;
      if (!Number.isFinite(positionSeconds) || positionSeconds < 0) return;

      const store = useDownloadStore.getState();
      const download = getScopedPodcastDownload(
        store.downloads,
        episodeId,
        scopeKey,
      );
      if (download?.localPath !== localPath) return;
      // The same retained projection is used by normal downloaded playback.
      const duration =
        Number.isFinite(durationSeconds) && durationSeconds > 0.001
          ? durationSeconds
          : download.episode.duration_seconds;
      if (
        download.episode.position_seconds === positionSeconds &&
        download.episode.duration_seconds === duration &&
        (!finished ||
          (download.episode.is_finished &&
            download.episode.progress_percent === 100))
      )
        return;
      store.updateDownloadEpisode(
        episodeId,
        {
          position_seconds: positionSeconds,
          ...(duration && duration > 0
            ? {
                duration_seconds: duration,
                progress_percent: Math.min(
                  100,
                  (positionSeconds / duration) * 100,
                ),
              }
            : {}),
          ...(finished ? { is_finished: true, progress_percent: 100 } : {}),
        },
        scopeKey,
      );
    };
  }, [episodeId, localPath, scopeKey, sessionKey]);

  return {
    initialPositionSeconds,
    savedDurationSeconds: episode?.duration_seconds ?? 0,
    savePosition,
  };
}
