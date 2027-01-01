import { useCallback, useEffect, useMemo, useState } from "react";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { getActionFailureFeedback } from "@noquitlingo/shared/feedback";
import { isInsecurePodcastAudioError } from "@noquitlingo/shared/podcast-media";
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
  recoverPodcastAudioSeparately?: boolean;
}

export function useUnifiedPlayerBundle({
  sourceType,
  contentId,
  audiobookTrackIndex,
  audiobookOrigin = "auto",
  podcastProxyPlaybackEnabled = false,
  desktopLocal = false,
  recoverPodcastAudioSeparately = false,
}: UseUnifiedPlayerBundleParams) {
  const { t } = useI18n();
  const [reloadVersion, setReloadVersion] = useState(0);
  const [audioRetryVersion, setAudioRetryVersion] = useState(0);
  const liveAudio = usePodcastPlaybackSource({
    episodeId: sourceType === "podcast" ? Number(contentId) : undefined,
    proxyPlaybackEnabled: podcastProxyPlaybackEnabled,
    reloadVersion: reloadVersion + audioRetryVersion,
  });
  const core = useUnifiedPlayerCore({
    sourceType,
    contentId,
    audiobookTrackIndex,
    audiobookOrigin,
    reloadVersion,
    podcastPlayback: desktopLocal ? undefined : liveAudio,
  });
  const { identity, scope, refresh } = core;
  const [position, setPosition] = useState<{
    identity: string;
    metadata: Record<string, unknown>;
  }>();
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
          metadata.progress_updated_at = latest?.updated_at ?? null;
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
  const currentProgressError =
    progressError?.identity === identity ? progressError.error : null;
  const transientAudioFailure =
    recoverPodcastAudioSeparately &&
    bundle &&
    liveAudio.error &&
    ["connection", "service"].includes(
      getActionFailureFeedback(liveAudio.error).category,
    )
      ? liveAudio.error
      : null;
  const audioRecoveryMessage = useMemo(
    () =>
      transientAudioFailure
        ? resolveWebActionFailure(
            transientAudioFailure,
            {
              messageDescriptor: describeMessage(
                "player:errors.audioUnavailableMessage",
              ),
            },
            { operation: "unified_player.audio.load", severity: "warning" },
          ).message
        : null,
    [transientAudioFailure],
  );
  const retryPodcastAudio = useCallback(() => {
    setAudioRetryVersion((value) => value + 1);
  }, []);
  const audioError =
    (transientAudioFailure ? null : liveAudio.error) ?? core.audioError;
  const hasUnusableAudiobookBundle =
    sourceType === "audiobook" && bundle && !core.audiobookTranscriptReady;
  // An audio-only snapshot is not a successful study load. Keep transcript
  // read failures actionable without making audio or progress prerequisites.
  const failure = hasUnusableAudiobookBundle
    ? core.error
    : (audioError ?? currentProgressError ?? core.error);
  const failureMessage = !bundle
    ? "player:status.contentUnavailable"
    : hasUnusableAudiobookBundle
      ? "player:errors.refreshContentMessage"
      : audioError
        ? "player:errors.audioUnavailableMessage"
        : currentProgressError
          ? "player:errors.progressLoadMessage"
          : "player:errors.refreshContentMessage";
  const feedback = useMemo(
    () =>
      failure
        ? resolveWebActionFailure(
            failure,
            {
              titleDescriptor: describeMessage(
                "player:errors.openContentTitle",
              ),
              messageDescriptor: describeMessage(failureMessage),
            },
            { operation: "unified_player.bundle.load" },
          ).message
        : null,
    [failure, failureMessage],
  );
  const restriction = core.insecureAudio
    ? t("content:audiobook.insecureAudioNotice")
    : feedback;
  const retryable =
    !core.insecureAudio && !isInsecurePodcastAudioError(failure);
  const retry = useCallback(() => {
    if (!retryable) return;
    // Subtitle/content retries must not rebuild healthy playback or its resume.
    if (!bundle || liveAudio.error || currentProgressError)
      setReloadVersion((value) => value + 1);
    void refresh();
  }, [bundle, liveAudio.error, currentProgressError, refresh, retryable]);

  return {
    bundle,
    isPrivatePodcast: core.isPrivatePodcast,
    checkingPrivatePodcast: core.checkingPrivatePodcast,
    loading: core.loading,
    retryable,
    error: !bundle || hasUnusableAudiobookBundle ? restriction : null,
    refreshError: bundle && !hasUnusableAudiobookBundle ? restriction : null,
    restrictionError:
      bundle &&
      (core.insecureAudio ||
        (liveAudio.error && !transientAudioFailure && !liveAudio.result) ||
        core.audioError ||
        currentProgressError)
        ? restriction
        : null,
    audioRecoveryMessage,
    retryPodcastAudio,
    refreshFailed: core.refreshFailed,
    audioUrl: !bundle
      ? ""
      : sourceType === "podcast"
        ? (liveAudio?.result?.audioUrl ?? "")
        : (bundle.audio_url ?? ""),
    podcastAudioSource: bundle ? (liveAudio?.result?.source ?? null) : null,
    podcastDesktopDownload: bundle
      ? liveAudio?.result?.desktopDownload
      : undefined,
    audioSourcePending: Boolean(
      bundle && sourceType === "podcast" && liveAudio.pending,
    ),
    audiobookTranscriptReady: core.audiobookTranscriptReady,
    transcriptChoices: core.transcriptChoices,
    retry,
  };
}
