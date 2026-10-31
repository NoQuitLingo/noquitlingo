import { useCallback, useEffect, useRef, useState } from "react";

import { composeDictationDraft } from "../contextualLookup/dictation";
import type {
  CaptionCompletedEvent,
  CaptionSessionReadyEvent,
  RealtimeCaptionCapability,
  RealtimeCaptionClientCallbacks,
  RealtimeCaptionMode,
} from "../voice/realtimeCaption";
import { RealtimeCaptionTranscriptAccumulator } from "../voice/realtimeCaptionTranscript";
import {
  reportSharedActionFailure,
  getActionFailureFeedback,
} from "../utils/actionFailureFeedback";
import { useUsageCapabilities } from "./useUsageCapabilities";
import { isUsageErrorCode } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";

export type RealtimeDictationPhase =
  "idle" | "connecting" | "listening" | "finalizing" | "error";

export interface RealtimeDictationCaptureAdapter {
  available: boolean;
  prepare?: () => Promise<void>;
  start: (onAudio: (audio: ArrayBuffer) => void) => Promise<void>;
  stop: (options: { flush: boolean }) => Promise<void>;
}

export interface RealtimeDictationClient {
  connect: (mode: RealtimeCaptionMode) => Promise<CaptionSessionReadyEvent>;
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
  loadCapability: () => Promise<RealtimeCaptionCapability>;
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
  loadCapability,
  maxChars,
  onChange,
  sessionKey,
  value,
}: UseRealtimeDictationOptions): RealtimeDictationViewModel {
  const usage = useUsageCapabilities();
  const usageRef = useRef(usage);
  usageRef.current = usage;
  const { formatMessage } = useI18n();
  const [available, setAvailable] = useState(false);
  const [phase, setPhase] = useState<RealtimeDictationPhase>("idle");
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
      generationRef.current += 1;
      void stopCapture(false);
      const client = clientRef.current;
      clientRef.current = null;
      client?.disconnect();
      transcriptRef.current.reset();
      phaseRef.current = "idle";
      if (updateState && mountedRef.current) {
        setPhase("idle");
        setError(null);
      }
    },
    [stopCapture],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      resetSession(false);
    };
  }, [resetSession]);

  useEffect(() => {
    let cancelled = false;
    if (!capture.available) {
      setAvailable(false);
      return undefined;
    }
    void loadCapability()
      .then((capability) => {
        if (!cancelled) {
          setAvailable(
            capability.enabled &&
              capability.mode === "streaming" &&
              capability.max_seconds > 0,
          );
        }
      })
      .catch((error) => {
        if (!cancelled) {
          reportSharedActionFailure(error, {
            operation: "voice.dictation.capability.load",
            severity: "warning",
          });
          setAvailable(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [capture.available, loadCapability]);

  useEffect(() => {
    resetSession(true);
  }, [resetSession, sessionKey]);

  const applyTranscript = useCallback(
    (text: string) => {
      onChange(composeDictationDraft(baseDraftRef.current, text, maxChars));
    },
    [maxChars, onChange],
  );

  const start = useCallback(async () => {
    if (
      disabled ||
      !available ||
      !usageRef.current.canGenerate("realtime_captions") ||
      (phaseRef.current !== "idle" && phaseRef.current !== "error")
    ) {
      return;
    }

    const generation = generationRef.current + 1;
    generationRef.current = generation;
    baseDraftRef.current = value;
    transcriptRef.current.reset();
    setError(null);
    updatePhase("connecting");

    let client: RealtimeDictationClient | null = null;
    try {
      await capture.prepare?.();
      if (!mountedRef.current || generationRef.current !== generation) return;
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
          usageRef.current.reportFailure("realtime_captions", event);
          reportSharedActionFailure(event, {
            operation: "voice.dictation.stream",
          });
          void stopCapture(false);
          if (mountedRef.current) {
            setError(
              isUsageErrorCode(event.code)
                ? formatMessage(
                    getActionFailureFeedback(event).messageDescriptor,
                  )
                : toDictationErrorMessage(event.code),
            );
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
      await activeClient.connect("dictation");
      if (!mountedRef.current || generationRef.current !== generation) {
        activeClient.disconnect();
        return;
      }
      await capture.start((audio) => activeClient.sendAudio(audio));
      if (!mountedRef.current || generationRef.current !== generation) {
        await stopCapture(false);
        activeClient.disconnect();
        return;
      }
      updatePhase("listening");
    } catch (cause) {
      if (mountedRef.current && generationRef.current === generation)
        usageRef.current.reportFailure("realtime_captions", cause);
      reportSharedActionFailure(cause, {
        operation: "voice.dictation.start",
      });
      await stopCapture(false);
      if (clientRef.current === client) clientRef.current = null;
      client?.disconnect();
      if (mountedRef.current && generationRef.current === generation) {
        setError(
          isUsageErrorCode(readErrorCode(cause))
            ? formatMessage(getActionFailureFeedback(cause).messageDescriptor)
            : toDictationErrorMessage(readErrorCode(cause)),
        );
        updatePhase("error");
      }
    }
  }, [
    applyTranscript,
    available,
    capture,
    createClient,
    disabled,
    formatMessage,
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
        setError(toDictationErrorMessage(readErrorCode(cause)));
        updatePhase("error");
      }
    }
  }, [resetSession, stopCapture, updatePhase]);

  const isActive =
    phase === "connecting" || phase === "listening" || phase === "finalizing";
  const cancel = useCallback(() => resetSession(true), [resetSession]);
  return {
    data: {
      available: available && usage.isEnabled("realtime_captions"),
      canStart:
        available &&
        usage.canGenerate("realtime_captions") &&
        !disabled &&
        (phase === "idle" || phase === "error"),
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

function toDictationErrorMessage(code: string): string {
  if (code === "permission_denied" || code === "NotAllowedError") {
    return "Microphone permission is required for voice input.";
  }
  if (code === "unauthorized") return "Sign in again to use voice input.";
  if (code === "session_limit_reached") {
    return "Voice input reached its time limit. You can edit the text or try again.";
  }
  return "Voice input is temporarily unavailable. Try again.";
}
