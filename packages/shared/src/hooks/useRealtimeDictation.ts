import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { composeDictationDraft } from "../contextualLookup/dictation";
import {
  getClientCapabilitiesSnapshot,
  useClientCapabilities,
  useContinuingClientOffer,
} from "../client-policy";
import {
  isRealtimeCaptionAvailable,
  RealtimeCaptionClientError,
  retireRealtimeCaptionClient,
  type CaptionCompletedEvent,
  type CaptionSessionReadyEvent,
  type RealtimeCaptionClientCallbacks,
  type RealtimeCaptionConnectionState,
  type RealtimeCaptionMode,
} from "../voice/realtimeCaption";
import { RealtimeCaptionTranscriptAccumulator } from "../voice/realtimeCaptionTranscript";
import {
  reportSharedActionFailure,
  getActionFailureFeedback,
} from "../utils/actionFailureFeedback";

import { authService, isUsageErrorCode } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";

export type RealtimeDictationPhase =
  "idle" | "connecting" | "listening" | "finalizing" | "error";

export interface RealtimeDictationCaptureAdapter {
  available: boolean;
  /** Returning false cancels a user-declined start without reporting a capture error. */
  prepare?: (isCurrent: () => boolean) => Promise<void | false>;
  start: (onAudio: (audio: ArrayBuffer) => void) => Promise<void>;
  stop: (options: { flush: boolean }) => Promise<void>;
}

export interface RealtimeDictationClient {
  readonly connectionState: RealtimeCaptionConnectionState;
  connect: (
    mode: RealtimeCaptionMode,
    canOpen: () => boolean,
  ) => Promise<CaptionSessionReadyEvent>;
  disconnect: () => void;
  finishInput: () => Promise<CaptionCompletedEvent>;
  sendAudio: (audio: ArrayBuffer) => void;
}

export interface UseRealtimeDictationOptions {
  capture: RealtimeDictationCaptureAdapter;
  createClient: (
    callbacks: RealtimeCaptionClientCallbacks,
  ) => RealtimeDictationClient;
  disabled?: boolean;
  feature: "dictation" | "lookup_dictation";
  maxChars: number;
  onChange: (value: string) => void;
  sessionKey: string;
  value: string;
}

export interface RealtimeDictationData {
  available: boolean;
  canStart: boolean;
  error: string | null;
  isActive: boolean;
  phase: RealtimeDictationPhase;
}

export interface RealtimeDictationActions {
  cancel: () => void;
  start: () => Promise<void>;
  stop: () => Promise<void>;
}

export interface RealtimeDictationViewModel {
  data: RealtimeDictationData;
  actions: RealtimeDictationActions;
}

export function useRealtimeDictationViewModel({
  capture,
  createClient,
  disabled = false,
  feature,
  maxChars,
  onChange,
  sessionKey,
  value,
}: UseRealtimeDictationOptions): RealtimeDictationViewModel {
  const { formatMessage, t } = useI18n();
  const capabilities = useClientCapabilities(capture.available);
  const offered =
    capture.available &&
    isRealtimeCaptionAvailable(capabilities?.features?.[feature]);
  const [phase, setPhase] = useState<RealtimeDictationPhase>("idle");
  const continuing = useContinuingClientOffer(
    offered,
    phase === "idle" || phase === "error" ? null : sessionKey,
  );
  const available = capture.available && continuing;
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const phaseRef = useRef<RealtimeDictationPhase>("idle");
  const clientRef = useRef<RealtimeDictationClient | null>(null);
  const baseDraftRef = useRef("");
  const transcriptRef = useRef(new RealtimeCaptionTranscriptAccumulator());

  const updatePhase = useCallback((nextPhase: RealtimeDictationPhase) => {
    phaseRef.current = nextPhase;
    if (mountedRef.current) setPhase(nextPhase);
  }, []);

  const errorMessage = useCallback(
    (failure: unknown) => {
      const code = readErrorCode(failure);
      if (code === "ai.consent.required" || isUsageErrorCode(code)) {
        return formatMessage(
          getActionFailureFeedback(failure).messageDescriptor,
        );
      }
      if (code === "permission_denied" || code === "NotAllowedError") {
        return "Microphone permission is required for voice input.";
      }
      if (code === "unauthorized") return "Sign in again to use voice input.";
      if (code === "session_limit_reached") {
        return "Voice input reached its time limit. You can edit the text or try again.";
      }
      return t("dictionary:conversation.voiceError");
    },
    [formatMessage, t],
  );

  const stopCapture = useCallback(
    async (flush: boolean) => {
      try {
        await capture.stop({ flush });
      } catch (error) {
        reportSharedActionFailure(error, {
          operation: "voice.dictation.capture.stop",
          severity: "warning",
        });
      }
    },
    [capture],
  );

  const resetSession = useCallback(
    (updateState: boolean) => {
      // Discard the draft callbacks and any late capture buffers immediately.
      // Only finish the PCM already sent; cancellation must not flush more audio.
      generationRef.current += 1;
      const client = clientRef.current;
      clientRef.current = null;
      void stopCapture(false);
      if (client) void retireRealtimeCaptionClient(client);
      transcriptRef.current.reset();
      phaseRef.current = "idle";
      if (updateState && mountedRef.current) {
        setPhase("idle");
        setError(null);
      }
    },
    [stopCapture],
  );

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      resetSession(false);
    };
  }, [resetSession]);

  useLayoutEffect(() => {
    resetSession(true);
  }, [available, feature, resetSession, sessionKey]);

  const applyTranscript = useCallback(
    (text: string) => {
      onChange(composeDictationDraft(baseDraftRef.current, text, maxChars));
    },
    [maxChars, onChange],
  );

  const runtime = authService.captureRuntimeGuard();
  const start = useCallback(async () => {
    const canOpen = () =>
      runtime() &&
      isRealtimeCaptionAvailable(
        getClientCapabilitiesSnapshot()?.features[feature],
      );
    if (
      !mountedRef.current ||
      disabled ||
      !offered ||
      !canOpen() ||
      (phaseRef.current !== "idle" && phaseRef.current !== "error")
    ) {
      return;
    }

    const generation = generationRef.current + 1;
    generationRef.current = generation;
    const isCurrent = () =>
      mountedRef.current && generationRef.current === generation;
    baseDraftRef.current = value;
    transcriptRef.current.reset();
    setError(null);
    updatePhase("connecting");

    let client: RealtimeDictationClient | null = null;
    try {
      const prepared = await capture.prepare?.(() => isCurrent() && canOpen());
      if (!isCurrent()) return;
      if (prepared === false || !canOpen()) {
        resetSession(true);
        return;
      }
      client = createClient({
        onCompleted: (event) => {
          if (generationRef.current !== generation) return;
          applyTranscript(event.text || transcriptRef.current.text);
          void stopCapture(false);
          if (clientRef.current === client) clientRef.current = null;
          updatePhase("idle");
        },
        onDisconnect: () => {
          if (generationRef.current !== generation) return;
          void stopCapture(false);
          if (clientRef.current === client) clientRef.current = null;
          if (phaseRef.current !== "error") updatePhase("idle");
        },
        onError: (event) => {
          if (generationRef.current !== generation) return;

          reportSharedActionFailure(event, {
            operation: "voice.dictation.stream",
          });
          void stopCapture(false);
          if (mountedRef.current) {
            setError(errorMessage(event));
            updatePhase("error");
          }
          if (clientRef.current === client) clientRef.current = null;
        },
        onFinal: (event) => {
          if (generationRef.current !== generation) return;
          if (
            transcriptRef.current.applyFinal({
              segmentId: event.segment_id,
              text: event.text,
            })
          ) {
            applyTranscript(transcriptRef.current.text);
          }
        },
        onInputEnded: () => {
          if (generationRef.current !== generation) return;
          updatePhase("finalizing");
          void stopCapture(false);
        },
        onPartial: (event) => {
          if (generationRef.current !== generation) return;
          if (
            transcriptRef.current.applyPartial({
              revision: event.revision,
              segmentId: event.segment_id,
              text: event.text,
            })
          ) {
            applyTranscript(transcriptRef.current.text);
          }
        },
      });
      clientRef.current = client;
      const activeClient = client;
      await activeClient.connect("dictation", () => isCurrent() && canOpen());
      if (!isCurrent() || clientRef.current !== activeClient) return;
      await capture.start((audio) => {
        if (isCurrent() && clientRef.current === activeClient)
          activeClient.sendAudio(audio);
      });
      if (!isCurrent() || clientRef.current !== activeClient) {
        if (!clientRef.current) await stopCapture(false);
        return;
      }
      updatePhase("listening");
    } catch (cause) {
      // A retired permission check never owned capture and must not stop a new turn.
      if (!isCurrent()) return;
      if (
        cause instanceof RealtimeCaptionClientError &&
        cause.code === "cancelled"
      ) {
        resetSession(true);
        return;
      }
      reportSharedActionFailure(cause, {
        operation: "voice.dictation.start",
      });
      await stopCapture(false);
      if (!isCurrent()) return;
      if (clientRef.current === client) {
        clientRef.current = null;
        if (client) void retireRealtimeCaptionClient(client);
      }
      if (mountedRef.current && generationRef.current === generation) {
        setError(errorMessage(cause));
        updatePhase("error");
      }
    }
  }, [
    applyTranscript,
    offered,
    runtime,
    resetSession,
    feature,
    capture,
    createClient,
    disabled,
    errorMessage,
    stopCapture,
    updatePhase,
    value,
  ]);

  const stop = useCallback(async () => {
    const client = clientRef.current;
    if (phaseRef.current === "connecting") {
      resetSession(true);
      return;
    }
    if (!client || phaseRef.current !== "listening") return;
    updatePhase("finalizing");
    await stopCapture(true);
    if (clientRef.current !== client) return;
    try {
      await client.finishInput();
    } catch (cause) {
      reportSharedActionFailure(cause, {
        operation: "voice.dictation.finish",
      });
      if (mountedRef.current && clientRef.current === client) {
        setError(errorMessage(cause));
        updatePhase("error");
      }
    }
  }, [errorMessage, resetSession, stopCapture, updatePhase]);

  const isActive =
    phase === "connecting" || phase === "listening" || phase === "finalizing";
  const cancel = useCallback(() => resetSession(true), [resetSession]);
  return {
    data: {
      available,
      canStart: offered && !disabled && (phase === "idle" || phase === "error"),
      error,
      isActive,
      phase,
    },
    actions: {
      cancel,
      start,
      stop,
    },
  };
}

function readErrorCode(error: unknown): string {
  const candidate = error as
    { code?: unknown; name?: unknown } | null | undefined;
  if (typeof candidate?.code === "string") return candidate.code;
  if (typeof candidate?.name === "string") return candidate.name;
  return "provider_unavailable";
}
