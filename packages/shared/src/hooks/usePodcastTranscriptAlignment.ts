import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  ApiError,
  AuthRuntimeChangedError,
  authService,
  podcastApi,
  runWithRequestDeadline,
  usageFailureFromPayload,
} from "@lumoralingo/api";
import type { MessageDescriptor } from "@lumoralingo/i18n";
import {
  getClientCapabilitiesSnapshot,
  refreshCapabilitiesOnRejection,
  useClientCapabilities,
  useContinuingClientOffer,
} from "../client-policy";
import { getActionFailureFeedback } from "../utils/actionFailureFeedback";
import type { PodcastAlignmentWindow } from "../utils/podcastTranscriptAlignment";
import {
  useAiServiceOnline,
  type AiFeaturePermission,
} from "./useAiPermissions";

export type PodcastAlignmentFeedback =
  | "aligned"
  | "notReady"
  | "noMatch"
  | "unavailable"
  | { message: MessageDescriptor };

type Options = {
  episodeId: number | null;
  identity: string | null;
  transcriptRevision: string | null;
  currentOffset: number;
  permission: AiFeaturePermission;
  snapshot: (seconds: 15 | 30) => Promise<PodcastAlignmentWindow | null>;
  onAligned: (seconds: number, window: PodcastAlignmentWindow) => void;
};

/** Explicit user action only. No automatic uploads, retries or offset persistence. */
export function usePodcastTranscriptAlignment(options: Options) {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const { episodeId, identity, transcriptRevision } = options;
  const alignment = useClientCapabilities(Boolean(episodeId && identity))
    ?.features.podcast_alignment;
  const online = useAiServiceOnline();
  const offered = online && alignment?.state === "available";
  const continuing = useContinuingClientOffer(offered, identity);
  const eligible = Boolean(
    episodeId &&
    identity &&
    transcriptRevision &&
    transcriptRevision !== "missing",
  );
  const available = eligible && offered;
  const latest = useRef({ ...options, available });
  useLayoutEffect(() => {
    latest.current = { ...options, available };
  }, [options, available]);
  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setBusy(false);
  }, []);

  useLayoutEffect(
    () => cancel,
    [eligible, continuing, episodeId, identity, transcriptRevision, cancel],
  );

  const align =
    useCallback(async (): Promise<PodcastAlignmentFeedback | null> => {
      if (active.current) return null;
      const captured = latest.current;
      if (!captured.available) return null;
      const controller = new AbortController();
      const runtimeIsCurrent = authService.captureRuntimeGuard();
      active.current = controller;
      setBusy(true);
      const current = () =>
        !controller.signal.aborted &&
        runtimeIsCurrent() &&
        latest.current.identity === captured.identity &&
        latest.current.transcriptRevision === captured.transcriptRevision &&
        latest.current.currentOffset === captured.currentOffset;
      const canSend = () => current() && latest.current.permission.canUse();
      try {
        if (!(await captured.permission.request()) || !canSend()) return null;
        // Freeze both windows before ASR, rather than collecting a different
        // variant or a much later playhead for the longer-window fallback.
        const [short, long] = await Promise.all([
          captured.snapshot(15),
          captured.snapshot(30),
        ]);
        if (!canSend()) return null;
        if (!short || !short.isCurrent()) return "notReady";
        const windows = [short];
        if (
          long &&
          long.isCurrent() &&
          Math.abs(short.mediaEndSeconds - long.mediaEndSeconds) <= 0.25
        )
          windows.push(long);
        for (const window of windows) {
          // An older POST may finish, but a longer-window upload requires a current offer.
          if (!latest.current.available || !canSend() || !window.isCurrent())
            return null;
          const result = await runWithRequestDeadline(
            (signal) =>
              refreshCapabilitiesOnRejection(
                podcastApi.alignTranscript(
                  captured.episodeId!,
                  {
                    transcript_revision: captured.transcriptRevision!,
                    pcm_base64: window.pcmBase64,
                    media_start_seconds: window.mediaStartSeconds,
                    media_end_seconds: window.mediaEndSeconds,
                  },
                  {
                    signal,
                    isCurrent: () =>
                      canSend() &&
                      window.isCurrent() &&
                      getClientCapabilitiesSnapshot()?.features
                        .podcast_alignment?.state === "available",
                  },
                ),
              ),
            75_000,
            controller.signal,
          );
          if (!canSend() || !window.isCurrent()) return null;
          if (result.transcript_revision !== captured.transcriptRevision)
            return "noMatch";
          if (
            result.status === "matched" &&
            typeof result.offset_seconds === "number" &&
            Number.isFinite(result.offset_seconds)
          ) {
            latest.current.onAligned(result.offset_seconds, window);
            return "aligned";
          }
          // A longer window cannot make contradictory native timing safe.
          if (
            ![
              "insufficient_speech",
              "insufficient_timing_anchors",
              "no_match",
            ].includes(result.status)
          )
            break;
        }
        return "noMatch";
      } catch (error) {
        if (!canSend() || error instanceof AuthRuntimeChangedError) return null;
        if (error instanceof ApiError && error.code === "ai.consent.required")
          return null;
        return usageFailureFromPayload(error)
          ? { message: getActionFailureFeedback(error).messageDescriptor }
          : "unavailable";
      } finally {
        if (active.current === controller) {
          active.current = null;
          setBusy(false);
        }
      }
    }, []);

  return {
    align,
    cancel,
    busy,
    available,
  };
}

/** Automatic corrections belong to this audio-source/revision session only.
 * Manual preferences retain their existing owner and are never overwritten. */
export function usePodcastAlignmentOffset(
  identity: string | null,
  manualOffset: number,
) {
  const [automatic, setAutomatic] = useState<{
    identity: string;
    seconds: number;
    isSameSource?: () => boolean;
  } | null>(null);
  // Retire, rather than hide, old corrections. A -> B -> A is a new session.
  useLayoutEffect(() => {
    if (
      automatic &&
      (automatic.identity !== identity ||
        (automatic.isSameSource && !automatic.isSameSource()))
    )
      setAutomatic(null);
  });
  const current = automatic?.identity === identity ? automatic : null;
  const apply = useCallback(
    (seconds: number, isSameSource?: () => boolean) => {
      if (identity && Number.isFinite(seconds))
        setAutomatic({ identity, seconds, isSameSource });
    },
    [identity],
  );
  const adjust = useCallback(
    (delta: number) => {
      if (!Number.isFinite(delta)) return;
      setAutomatic((previous) =>
        previous?.identity === identity
          ? {
              ...previous,
              seconds: Math.round((previous.seconds + delta) * 10) / 10,
            }
          : previous,
      );
    },
    [identity],
  );
  const clear = useCallback(() => setAutomatic(null), []);
  return {
    seconds: current?.seconds ?? manualOffset,
    isAutomatic: Boolean(current),
    apply,
    adjust,
    clear,
  };
}
