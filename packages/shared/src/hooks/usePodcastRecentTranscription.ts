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
  type PodcastRecentTranscriptionResponse,
} from "@lumoralingo/api";
import type { MessageDescriptor } from "@lumoralingo/i18n";
import type { PodcastAlignmentWindow } from "../utils/podcastTranscriptAlignment";
import { getActionFailureFeedback } from "../utils/actionFailureFeedback";

export type PodcastRecentTranscriptionState = {
  status: "idle" | "loading" | "ready" | "notReady" | "empty" | "error";
  result?: PodcastRecentTranscriptionResponse;
  message?: MessageDescriptor;
};

type Options = {
  episodeId: number | null;
  identity: string | null;
  snapshot: (seconds: 15 | 30) => Promise<PodcastAlignmentWindow | null>;
};

/** User-triggered, ephemeral text from the actual preceding playback window. */
export function usePodcastRecentTranscription(options: Options) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  const active = useRef<AbortController | null>(null);
  const [available, setAvailable] = useState(false);
  const [state, setState] = useState<PodcastRecentTranscriptionState>({
    status: "idle",
  });
  const clear = useCallback(() => {
    active.current?.abort();
    active.current = null;
    setState({ status: "idle" });
  }, []);

  useEffect(() => {
    clear();
    setAvailable(false);
    if (!options.episodeId || !options.identity) return;
    const controller = new AbortController();
    const runtimeCurrent = authService.captureRuntimeGuard();
    void runWithRequestDeadline(
      (signal) => podcastApi.recentTranscriptionCapability({ signal }),
      10_000,
      controller.signal,
    )
      .then((capability) => {
        if (!controller.signal.aborted && runtimeCurrent())
          setAvailable(capability.available);
      })
      .catch(() => undefined);
    return () => {
      controller.abort();
      active.current?.abort();
      active.current = null;
    };
  }, [options.episodeId, options.identity, clear]);

  const transcribe = useCallback(async () => {
    if (active.current || !available) return;
    const captured = latest.current;
    if (!captured.episodeId || !captured.identity) return;
    const controller = new AbortController();
    const runtimeCurrent = authService.captureRuntimeGuard();
    active.current = controller;
    const current = () =>
      active.current === controller &&
      !controller.signal.aborted &&
      runtimeCurrent() &&
      latest.current.episodeId === captured.episodeId &&
      latest.current.identity === captured.identity;
    setState({ status: "loading" });
    try {
      const window = await captured.snapshot(15);
      if (!current()) return;
      if (!window || !window.isCurrent()) {
        setState({ status: "notReady" });
        return;
      }
      const result = await runWithRequestDeadline(
        (signal) =>
          podcastApi.transcribeRecent(
            captured.episodeId!,
            {
              pcm_base64: window.pcmBase64,
              media_start_seconds: window.mediaStartSeconds,
              media_end_seconds: window.mediaEndSeconds,
            },
            { signal },
          ),
        75_000,
        controller.signal,
      );
      if (!current() || !(window.isSameSource?.() ?? window.isCurrent()))
        return;
      setState({ status: result.text.trim() ? "ready" : "empty", result });
    } catch (error) {
      if (current())
        setState({
          status: "error",
          message: getActionFailureFeedback(error).messageDescriptor,
        });
    } finally {
      if (active.current === controller) {
        active.current = null;
        // A retired audio source cannot leave a permanent spinner.
        setState((previous) =>
          previous.status === "loading" ? { status: "idle" } : previous,
        );
      }
    }
  }, [available]);

  return {
    available,
    state,
    transcribe,
    clear,
    busy: state.status === "loading",
  };
}

export type PodcastRecentTranscription = ReturnType<
  typeof usePodcastRecentTranscription
>;
