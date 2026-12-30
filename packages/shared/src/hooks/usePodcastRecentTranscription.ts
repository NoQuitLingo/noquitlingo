import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  AuthRuntimeChangedError,
  authService,
  podcastApi,
  runWithRequestDeadline,
  type PodcastPreparedAudio,
  type PodcastRecentTranscriptionResponse,
} from "@noquitlingo/api";
import type { MessageDescriptor } from "@noquitlingo/i18n";
import {
  getClientCapabilitiesSnapshot,
  refreshCapabilitiesOnRejection,
  useClientCapabilities,
  useContinuingClientOffer,
} from "../client-policy";
import type { PodcastAlignmentWindow } from "../utils/podcastTranscriptAlignment";
import { getActionFailureFeedback } from "../utils/actionFailureFeedback";
import { newLocalEvidenceId } from "../localData/identity";

/** Optional local-only decoded PCM from the same frozen media interval. */
export type RecentPodcastReplayAudio = Readonly<{
  pcm16Base64: string;
  sampleRate: number;
  channelCount: number;
}>;

export type RecentPodcastAudioWindow = PodcastAlignmentWindow & {
  replayAudio?: RecentPodcastReplayAudio;
};

export type RecentPodcastSegment = Readonly<{
  captureId: string;
  episodeId: number;
  startSeconds: number;
  endSeconds: number;
  transcript: string;
  contentLanguage?: string;
  timedSpans?: PodcastRecentTranscriptionResponse["timed_spans"];
  audio: PodcastPreparedAudio;
  replayAudio?: RecentPodcastReplayAudio;
}>;

export type PodcastRecentTranscriptionState = {
  status:
    | "idle"
    | "loading"
    | "ready"
    | "notReady"
    | "empty"
    | "error"
    | "unavailable";
  result?: PodcastRecentTranscriptionResponse;
  segment?: RecentPodcastSegment;
  message?: MessageDescriptor;
};

type Options = {
  episodeId: number | null;
  identity: string | null;
  snapshot: (seconds: 15 | 30) => Promise<RecentPodcastAudioWindow | null>;
  /** A fresh permission-only check for each attempt, including frozen-window retries. */
  confirmUpload?: () => Promise<boolean>;
  /** Also fence the actual send, which may have to wait for auth. */
  canUpload?: () => boolean;
  prepareAudio?: boolean;
  pause?: () => void | Promise<void>;
  /** Keep playback and the panel idle until a full click-time window is available. */
  waitForCapture?: boolean;
};
type CaptureTrigger = {
  /** Only explicit gestures can ask for consent. Sensor triggers remain read-only. */
  requestUpload?: () => Promise<boolean>;
  /** Checked until capture is allowed to pause the player. */
  canStart?: () => boolean;
  onAccepted?: () => void;
  /** First permitted, usable snapshot only; before a waitForCapture panel opens. */
  onCaptured?: () => void;
  onNotReady?: () => void;
};

type FrozenCapture = {
  captureId: string;
  window: RecentPodcastAudioWindow;
  runtimeCurrent: () => boolean;
};

function canPrepare(window: RecentPodcastAudioWindow, tempo: boolean) {
  return Boolean(
    window.captureStage &&
    window.playbackRate &&
    (window.captureStage !== "post_speed" ||
      Math.abs(window.playbackRate - 1) <= 0.001 ||
      tempo),
  );
}

/** One explicit capture. Transcription retries never move its media interval. */
export function usePodcastRecentTranscription(options: Options) {
  const feature =
    useClientCapabilities()?.features?.podcast_recent_transcription;
  const available =
    feature?.state === "available" &&
    (!options.prepareAudio || feature.prepared_audio === true);
  const tempo = feature?.tempo_restoration === true;
  return useRecentTranscriptionController(options, available, tempo);
}

type LocalTranscript = (
  window: RecentPodcastAudioWindow,
) => Promise<PodcastRecentTranscriptionResponse>;

/** The bundled lesson shares the capture, freeze, retry and replay lifecycle.
 * Its read-only transcript source replaces the upload transport entirely. */
export function useLocalPodcastTranscription(
  options: Pick<Options, "episodeId" | "identity" | "snapshot" | "pause">,
  readTranscript: LocalTranscript,
) {
  return useRecentTranscriptionController(
    { ...options, prepareAudio: true, waitForCapture: true },
    true,
    false,
    readTranscript,
  );
}

function useRecentTranscriptionController(
  options: Options,
  available: boolean,
  tempo: boolean,
  readTranscript?: LocalTranscript,
) {
  const continuing = useContinuingClientOffer(available, options.identity);
  const submitted = useRef<AbortController | null>(null);
  const active = useRef<AbortController | null>(null);
  const frozen = useRef<FrozenCapture | null>(null);
  const latest = useRef({ ...options, available, tempo });
  const [state, setState] = useState<PodcastRecentTranscriptionState>({
    status: "idle",
  });
  const clear = useCallback(() => {
    active.current?.abort();
    active.current = null;
    frozen.current = null;
    setState({ status: "idle" });
  }, []);
  const scope = authService.getSessionScope();

  useLayoutEffect(() => {
    // Withdraw pending work, not already prepared clips or local replay.
    if (
      active.current &&
      (!continuing ||
        (!available && submitted.current !== active.current) ||
        (available &&
          options.prepareAudio &&
          frozen.current &&
          !canPrepare(frozen.current.window, tempo)))
    ) {
      active.current.abort();
      active.current = null;
      setState((previous) =>
        previous.status === "loading"
          ? { status: continuing && !available ? "idle" : "unavailable" }
          : previous,
      );
    }
    latest.current = { ...options, available, tempo };
  });

  useLayoutEffect(() => {
    clear();
    return () => {
      active.current?.abort();
      active.current = null;
      frozen.current = null;
    };
  }, [options.episodeId, options.identity, options.prepareAudio, scope, clear]);

  // Also fence a source reload or A -> B -> A switch with equal visible IDs.
  useEffect(() => {
    const capture = frozen.current;
    if (
      capture &&
      (!capture.runtimeCurrent() || !(capture.window.isSameSource?.() ?? true))
    )
      clear();
  });

  const transcribe = useCallback(
    async (trigger?: CaptureTrigger) => {
      const captured = latest.current;
      if (
        active.current ||
        trigger?.canStart?.() === false ||
        (!trigger?.requestUpload && captured.canUpload?.() === false)
      )
        return;
      if (!captured.available) return;
      if (!captured.episodeId || !captured.identity) {
        setState({ status: "unavailable" });
        return;
      }
      const controller = new AbortController();
      const runtimeCurrent = authService.captureRuntimeGuard();
      active.current = controller;
      let started = false;
      const current = () =>
        active.current === controller &&
        !controller.signal.aborted &&
        runtimeCurrent() &&
        latest.current.episodeId === captured.episodeId &&
        latest.current.identity === captured.identity &&
        captured.canUpload?.() !== false &&
        (started || trigger?.canStart?.() !== false);
      const checkPreparation = (window: RecentPodcastAudioWindow) => {
        if (!captured.prepareAudio || canPrepare(window, latest.current.tempo))
          return true;
        setState({ status: "unavailable" });
        return false;
      };
      const start = async () => {
        started = true;
        setState({ status: "loading" });
        await captured.pause?.();
      };
      try {
        trigger?.onAccepted?.();
        let capture = frozen.current;
        if (
          capture &&
          (!capture.runtimeCurrent() ||
            !(capture.window.isSameSource?.() ?? capture.window.isCurrent()))
        ) {
          clear();
          return;
        }
        if (!capture) {
          // Keep the capture anchored to the tap while verifying permission;
          // don't pause playback or transmit audio while permission is unknown.
          const [window, permitted] = await Promise.all([
            captured.snapshot(15),
            (trigger?.requestUpload ?? captured.confirmUpload)?.(),
            captured.waitForCapture ||
            captured.confirmUpload ||
            trigger?.requestUpload
              ? undefined
              : start(),
          ]);
          if (permitted === false || !current()) return;
          if (!window || !window.isCurrent()) {
            if (trigger?.onNotReady) trigger.onNotReady();
            else setState({ status: "notReady" });
            return;
          }
          if (!checkPreparation(window)) return;
          trigger?.onCaptured?.();
          if (!started) {
            await start();
            if (!current() || !window.isCurrent() || !checkPreparation(window))
              return;
          }
          capture = { captureId: newLocalEvidenceId(), window, runtimeCurrent };
          frozen.current = capture;
        } else {
          if (!checkPreparation(capture.window)) return;
          if (
            (await (trigger?.requestUpload ?? captured.confirmUpload)?.()) ===
              false ||
            !current()
          )
            return;
          started = true;
          setState({ status: "loading" });
        }
        const { window, captureId } = capture;
        submitted.current = controller;
        const result = readTranscript
          ? await readTranscript(window)
          : await runWithRequestDeadline(
              (signal) =>
                refreshCapabilitiesOnRejection(
                  podcastApi.transcribeRecent(
                    captured.episodeId!,
                    {
                      pcm_base64: window.pcmBase64,
                      media_start_seconds: window.mediaStartSeconds,
                      media_end_seconds: window.mediaEndSeconds,
                      ...(captured.prepareAudio
                        ? {
                            prepare_audio: true,
                            capture_stage: window.captureStage,
                            capture_playback_rate: window.playbackRate,
                          }
                        : {}),
                    },
                    {
                      captureId,
                      signal,
                      isCurrent: () => {
                        const offer =
                          getClientCapabilitiesSnapshot()?.features
                            .podcast_recent_transcription;
                        return (
                          current() &&
                          offer?.state === "available" &&
                          (!captured.prepareAudio ||
                            (offer.prepared_audio === true &&
                              canPrepare(
                                window,
                                offer.tempo_restoration === true,
                              )))
                        );
                      },
                    },
                  ),
                ),
              75_000,
              controller.signal,
            );
        if (!current() || !(window.isSameSource?.() ?? window.isCurrent()))
          return;
        if (
          captured.prepareAudio &&
          (!result.prepared_audio ||
            result.media_start_seconds !== window.mediaStartSeconds ||
            result.media_end_seconds !== window.mediaEndSeconds)
        )
          throw new Error("Invalid prepared segment");
        const segment =
          captured.prepareAudio && result.prepared_audio && result.text.trim()
            ? Object.freeze({
                captureId,
                episodeId: captured.episodeId,
                startSeconds: window.mediaStartSeconds,
                endSeconds: window.mediaEndSeconds,
                transcript: result.text.trim(),
                contentLanguage: result.content_language,
                timedSpans:
                  result.text === result.text.trim()
                    ? result.timed_spans
                    : undefined,
                audio: result.prepared_audio,
                ...(window.replayAudio
                  ? { replayAudio: window.replayAudio }
                  : {}),
              })
            : undefined;
        setState({
          status: result.text.trim() ? "ready" : "empty",
          result,
          ...(segment ? { segment } : {}),
        });
      } catch (error) {
        if (current() && !(error instanceof AuthRuntimeChangedError))
          setState(
            error instanceof Error && error.message === "capture_unavailable"
              ? { status: "unavailable" }
              : {
                  status: "error",
                  message: getActionFailureFeedback(error).messageDescriptor,
                },
          );
      } finally {
        if (submitted.current === controller) submitted.current = null;
        if (active.current === controller) {
          active.current = null;
          setState((previous) =>
            previous.status === "loading" ? { status: "idle" } : previous,
          );
        }
      }
    },
    [clear, readTranscript],
  );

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
