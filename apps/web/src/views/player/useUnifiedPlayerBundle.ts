import { useCallback, useEffect, useMemo, useState } from "react";
import { message as describeMessage } from "@lumoralingo/i18n";
import {
  getAudiobookProgress,
  type AudiobookContentOrigin,
} from "../../api/audiobook";
import { getLatestPosition, getLocalPosition } from "../../utils/localProgress";
import { getWebClientCache } from "../../lib/webClientCache";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
import { usePodcastPlaybackSource } from "./usePodcastPlaybackSource";
import { useUnifiedPlayerCore } from "./useUnifiedPlayerCore";

interface UseUnifiedPlayerBundleParams {
  sourceType: string | undefined;
  contentId: string | undefined;
  audiobookTrackIndex: number;
  audiobookOrigin?: AudiobookContentOrigin;
  podcastProxyPlaybackEnabled?: boolean;
  desktopLocal?: boolean;
}

export function useUnifiedPlayerBundle({
  sourceType,
  contentId,
  audiobookTrackIndex,
  audiobookOrigin = "auto",
  podcastProxyPlaybackEnabled = false,
  desktopLocal = false,
}: UseUnifiedPlayerBundleParams) {
  const [reloadVersion, setReloadVersion] = useState(0);
  const core = useUnifiedPlayerCore({
    sourceType,
    contentId,
    audiobookTrackIndex,
    audiobookOrigin,
    reloadVersion,
  });
  const { identity, scope, refresh } = core;
  const [position, setPosition] = useState<{
    identity: string;
    metadata: Record<string, unknown>;
  }>();
  const liveAudio = usePodcastPlaybackSource({
    episodeId: sourceType === "podcast" ? Number(contentId) : undefined,
    proxyPlaybackEnabled: podcastProxyPlaybackEnabled,
    reloadVersion,
  });
  const [progressError, setProgressError] = useState<{
    identity: string;
    error: unknown;
  }>();

  useEffect(() => {
    if (
      !scope ||
      !contentId ||
      (sourceType !== "podcast" && sourceType !== "audiobook")
    )
      return;
    let cancelled = false;
    const controller = new AbortController();
    setProgressError(undefined);
    void (async () => {
      try {
        const metadata: Record<string, unknown> = {};
        if (sourceType === "podcast") {
          const latest = await getLatestPosition(Number(contentId), {
            desktopLocal,
            signal: controller.signal,
          });
          metadata.position_seconds = latest.position;
          metadata.is_finished = latest.isFinished;
        } else {
          const latest = await getAudiobookProgress(
            contentId,
            audiobookOrigin,
            { signal: controller.signal },
          );
          metadata.current_position =
            Number(latest?.track_index ?? 0) === audiobookTrackIndex
              ? Math.max(0, Number(latest?.position_seconds ?? 0))
              : 0;
        }
        if (!cancelled && getWebClientCache().getScope() === scope)
          setPosition({ identity, metadata });
      } catch (error) {
        if (!cancelled) {
          setProgressError({ identity, error });
          reportWebActionFailure(error, {
            operation: "unified_player.progress.load",
            severity: "warning",
          });
        }
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    scope,
    identity,
    sourceType,
    contentId,
    audiobookOrigin,
    audiobookTrackIndex,
    desktopLocal,
    reloadVersion,
  ]);

  useEffect(() => {
    if (!scope || !liveAudio.owned || desktopLocal || !contentId) return;
    let cancelled = false;
    // Download position remains independent of the review/session authority.
    void getLocalPosition(Number(contentId))
      .then((local) => {
        if (!cancelled && getWebClientCache().getScope() === scope)
          setPosition((previous) =>
            previous?.identity === identity
              ? previous
              : {
                  identity,
                  metadata: {
                    position_seconds:
                      local?.position ?? local?.current_position ?? 0,
                  },
                },
          );
      })
      .catch((error) => {
        if (!cancelled) setProgressError({ identity, error });
      });
    return () => {
      cancelled = true;
    };
  }, [
    scope,
    identity,
    contentId,
    liveAudio.owned,
    desktopLocal,
    reloadVersion,
  ]);

  const bundle = useMemo(
    () =>
      core.bundle
        ? {
            ...core.bundle,
            metadata: {
              ...core.bundle.metadata,
              ...(position?.identity === identity ? position.metadata : {}),
            },
          }
        : null,
    [core.bundle, identity, position],
  );
  const failure =
    core.error ??
    liveAudio?.error ??
    (progressError?.identity === identity ? progressError.error : null);
  const feedback = useMemo(
    () =>
      failure
        ? resolveWebActionFailure(
            failure,
            {
              titleDescriptor: describeMessage(
                "player:errors.openContentTitle",
              ),
              messageDescriptor: describeMessage(
                "player:errors.openContentMessage",
              ),
            },
            { operation: "unified_player.bundle.load" },
          ).message
        : null,
    [failure],
  );
  const retry = useCallback(() => {
    setReloadVersion((value) => value + 1);
    void refresh();
  }, [refresh]);

  return {
    bundle,
    loading: core.loading,
    error: bundle ? null : feedback,
    refreshError: bundle ? feedback : null,
    refreshFailed: core.refreshFailed,
    audioUrl: !bundle
      ? ""
      : sourceType === "podcast"
        ? (liveAudio?.result?.audioUrl ?? "")
        : (bundle.audio_url ?? ""),
    podcastAudioSource: bundle ? (liveAudio?.result?.source ?? null) : null,
    audioSourcePending: Boolean(
      bundle && sourceType === "podcast" && liveAudio.pending,
    ),
    retry,
  };
}
