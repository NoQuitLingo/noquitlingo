import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  authService,
  podcastApi,
  runWithRequestDeadline,
} from "@lumoralingo/api";
import { useUsageCapabilities } from "./useUsageCapabilities";
import type { PodcastAlignmentWindow } from "../utils/podcastTranscriptAlignment";

export type PodcastAlignmentFeedback =
  "aligned" | "notReady" | "noMatch" | "unavailable";

type Options = {
  episodeId: number | null;
  identity: string | null;
  transcriptRevision: string | null;
  currentOffset: number;
  snapshot: (seconds: 15 | 30) => Promise<PodcastAlignmentWindow | null>;
  onAligned: (seconds: number, window: PodcastAlignmentWindow) => void;
};

/** Explicit user action only. No automatic uploads, retries or offset persistence. */
export function usePodcastTranscriptAlignment(options: Options) {
  const usage = useUsageCapabilities();
  const usageRef = useRef(usage);
  usageRef.current = usage;
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  }, [options]);
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [available, setAvailable] = useState(false);
  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setBusy(false);
  }, []);

  useEffect(() => {
    cancel();
    setAvailable(false);
    if (!options.episodeId || !options.identity) return;
    const controller = new AbortController();
    const isCurrent = authService.captureRuntimeGuard();
    void runWithRequestDeadline(
      (signal) => podcastApi.alignmentCapability({ signal }),
      10_000,
      controller.signal,
    )
      .then((capability) => {
        if (!controller.signal.aborted && isCurrent())
          setAvailable(capability.available);
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
      cancel();
    };
  }, [options.episodeId, options.identity, cancel]);

  const align =
    useCallback(async (): Promise<PodcastAlignmentFeedback | null> => {
      if (active.current) return null;
      const captured = latest.current;
      if (
        !available ||
        !usageRef.current.canGenerate("audio_transcription") ||
        !captured.episodeId ||
        !captured.identity ||
        !captured.transcriptRevision ||
        captured.transcriptRevision === "missing"
      )
        return "unavailable";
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
      try {
        // Freeze both windows before ASR, rather than collecting a different
        // variant or a much later playhead for the longer-window fallback.
        const [short, long] = await Promise.all([
          captured.snapshot(15),
          captured.snapshot(30),
        ]);
        if (!current()) return null;
        if (!short || !short.isCurrent()) return "notReady";
        const windows = [short];
        if (
          long &&
          long.isCurrent() &&
          Math.abs(short.mediaEndSeconds - long.mediaEndSeconds) <= 0.25
        )
          windows.push(long);
        for (const window of windows) {
          if (!current() || !window.isCurrent()) return null;
          const result = await runWithRequestDeadline(
            (signal) =>
              podcastApi.alignTranscript(
                captured.episodeId!,
                {
                  transcript_revision: captured.transcriptRevision!,
                  pcm_base64: window.pcmBase64,
                  media_start_seconds: window.mediaStartSeconds,
                  media_end_seconds: window.mediaEndSeconds,
                },
                { signal },
              ),
            75_000,
            controller.signal,
          );
          if (!current() || !window.isCurrent()) return null;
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
        if (current())
          usageRef.current.reportFailure("audio_transcription", error);
        return current() ? "unavailable" : null;
      } finally {
        if (active.current === controller) {
          active.current = null;
          setBusy(false);
        }
      }
    }, [available]);

  return {
    align,
    cancel,
    busy,
    available: available && usage.canGenerate("audio_transcription"),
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
