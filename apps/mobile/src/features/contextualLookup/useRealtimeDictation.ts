import {
  composeDictationDraft,
  RealtimeCaptionTranscriptAccumulator,
} from "@lumoralingo/shared";
import {
  requestRecordingPermissionsAsync,
  useAudioStream,
  type AudioStreamBuffer,
} from "expo-audio";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import {
  getRealtimeCaptionCapability,
  RealtimeCaptionClient,
  type RealtimeCaptionClientError,
} from "../../services/voice/RealtimeCaptionClient";
import { normalizePcm16Mono } from "../../services/voice/pcmAudio";

export type RealtimeDictationPhase =
  "idle" | "connecting" | "listening" | "finalizing" | "error";

interface UseRealtimeDictationOptions {
  disabled?: boolean;
  maxChars: number;
  onChange: (value: string) => void;
  sessionKey: string;
  value: string;
}

export interface RealtimeDictationViewModel {
  available: boolean;
  canStart: boolean;
  error: string | null;
  isActive: boolean;
  phase: RealtimeDictationPhase;
  start: () => Promise<void>;
  stop: () => Promise<void>;
}

export function useRealtimeDictation({
  disabled = false,
  maxChars,
  onChange,
  sessionKey,
  value,
}: UseRealtimeDictationOptions): RealtimeDictationViewModel {
  const [available, setAvailable] = useState(false);
  const [phase, setPhase] = useState<RealtimeDictationPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const phaseRef = useRef(phase);
  const clientRef = useRef<RealtimeCaptionClient | null>(null);
  const baseDraftRef = useRef("");
  const transcriptRef = useRef(new RealtimeCaptionTranscriptAccumulator());
  phaseRef.current = phase;

  const handleAudioBuffer = useCallback((event: AudioStreamBuffer) => {
    const client = clientRef.current;
    if (!client || client.connectionState !== "ready") return;
    const normalized = normalizePcm16Mono(
      event.data as ArrayBuffer,
      event.sampleRate,
      event.channels,
    );
    if (normalized.byteLength) client.sendAudio(normalized);
  }, []);

  const { stream: audioStream } = useAudioStream({
    channels: 1,
    encoding: "int16",
    onBuffer: handleAudioBuffer,
    sampleRate: 16_000,
  });
  const audioStreamRef = useRef(audioStream);
  audioStreamRef.current = audioStream;

  const stopCapture = useCallback(() => {
    try {
      audioStreamRef.current.stop();
    } catch {
      // Capture may already have stopped after an OS interruption.
    }
  }, []);

  const resetSession = useCallback(
    (updateState: boolean) => {
      generationRef.current += 1;
      stopCapture();
      const client = clientRef.current;
      clientRef.current = null;
      client?.disconnect();
      transcriptRef.current.reset();
      if (updateState && mountedRef.current) {
        setPhase("idle");
        setError(null);
      }
    },
    [stopCapture],
  );

  useEffect(() => {
    let cancelled = false;
    if (Platform.OS === "web") return undefined;
    void getRealtimeCaptionCapability()
      .then((capability) => {
        if (!cancelled) {
          setAvailable(
            capability.enabled &&
              capability.mode === "streaming" &&
              capability.max_seconds > 0,
          );
        }
      })
      .catch(() => {
        if (!cancelled) setAvailable(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    resetSession(true);
  }, [resetSession, sessionKey]);

  useEffect(() => {
    mountedRef.current = true;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active" && clientRef.current) resetSession(true);
    });
    return () => {
      mountedRef.current = false;
      subscription.remove();
      resetSession(false);
    };
  }, [resetSession]);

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
      (phaseRef.current !== "idle" && phaseRef.current !== "error")
    ) {
      return;
    }
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    baseDraftRef.current = value;
    transcriptRef.current.reset();
    setError(null);
    setPhase("connecting");

    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        throw Object.assign(new Error("Microphone permission is required."), {
          code: "permission_denied",
        });
      }
      if (!mountedRef.current || generationRef.current !== generation) return;

      const client = new RealtimeCaptionClient({
        onCompleted: (event) => {
          if (generationRef.current !== generation) return;
          applyTranscript(event.text || transcriptRef.current.text);
          stopCapture();
          if (mountedRef.current) setPhase("idle");
        },
        onDisconnect: () => {
          if (generationRef.current !== generation) return;
          stopCapture();
          if (clientRef.current === client) clientRef.current = null;
          if (mountedRef.current && phaseRef.current !== "error") {
            setPhase("idle");
          }
        },
        onError: (event) => {
          if (generationRef.current !== generation) return;
          stopCapture();
          if (mountedRef.current) {
            setError(toDictationErrorMessage(event.code, event.message));
            setPhase("error");
          }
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
          stopCapture();
          if (mountedRef.current) setPhase("finalizing");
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
      await client.connect("dictation");
      if (!mountedRef.current || generationRef.current !== generation) {
        client.disconnect();
        return;
      }
      await audioStreamRef.current.start();
      if (!mountedRef.current || generationRef.current !== generation) {
        stopCapture();
        client.disconnect();
        return;
      }
      setPhase("listening");
    } catch (cause) {
      stopCapture();
      const client = clientRef.current;
      clientRef.current = null;
      client?.disconnect();
      if (mountedRef.current && generationRef.current === generation) {
        setError(
          toDictationErrorMessage(readErrorCode(cause), readError(cause)),
        );
        setPhase("error");
      }
    }
  }, [applyTranscript, available, disabled, stopCapture, value]);

  const stop = useCallback(async () => {
    const client = clientRef.current;
    if (phaseRef.current === "connecting") {
      resetSession(true);
      return;
    }
    if (!client || phaseRef.current !== "listening") return;
    stopCapture();
    setPhase("finalizing");
    try {
      await client.finishInput();
    } catch (cause) {
      if (mountedRef.current && clientRef.current === client) {
        setError(
          toDictationErrorMessage(readErrorCode(cause), readError(cause)),
        );
        setPhase("error");
      }
    }
  }, [resetSession, stopCapture]);

  const isActive =
    phase === "connecting" || phase === "listening" || phase === "finalizing";
  return {
    available,
    canStart: available && !disabled && (phase === "idle" || phase === "error"),
    error,
    isActive,
    phase,
    start,
    stop,
  };
}

function readError(error: unknown): string {
  return error instanceof Error ? error.message : "Voice input failed.";
}

function readErrorCode(error: unknown): string {
  return typeof (error as RealtimeCaptionClientError | undefined)?.code ===
    "string"
    ? (error as RealtimeCaptionClientError).code
    : "provider_unavailable";
}

function toDictationErrorMessage(code: string, fallback: string): string {
  if (code === "permission_denied") {
    return "Microphone permission is required for voice input.";
  }
  if (code === "unauthorized") return "Sign in again to use voice input.";
  if (code === "session_limit_reached") {
    return "Voice input reached its time limit. You can edit the text or try again.";
  }
  return fallback || "Voice input is temporarily unavailable.";
}
