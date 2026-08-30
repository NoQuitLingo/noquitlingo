import {
  composeDictationDraft,
  RealtimeCaptionTranscriptAccumulator,
} from "@lumoralingo/shared";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  copyInt16Buffer,
  floatTo16BitPcm,
  resampleLinear,
} from "../api/realtime-caption-audio";
import {
  getRealtimeCaptionCapability,
  RealtimeCaptionClient,
  type RealtimeCaptionClientError,
} from "../api/realtime-captions";

export type RealtimeDictationPhase =
  "idle" | "connecting" | "listening" | "finalizing" | "error";

interface UseRealtimeDictationOptions {
  disabled?: boolean;
  maxChars: number;
  onChange: (value: string) => void;
  sessionKey: string;
  value: string;
}

interface WebMicrophoneCapture {
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  stream: MediaStream;
  worklet: AudioWorkletNode;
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

const TARGET_SAMPLE_RATE_HZ = 16_000;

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
  const captureRef = useRef<WebMicrophoneCapture | null>(null);
  const baseDraftRef = useRef("");
  const transcriptRef = useRef(new RealtimeCaptionTranscriptAccumulator());
  phaseRef.current = phase;

  const releaseCapture = useCallback(() => {
    const capture = captureRef.current;
    captureRef.current = null;
    if (!capture) return;
    capture.worklet.port.onmessage = null;
    capture.worklet.disconnect();
    capture.source.disconnect();
    capture.stream.getTracks().forEach((track) => track.stop());
    if (capture.context.state !== "closed") void capture.context.close();
  }, []);

  const resetSession = useCallback(
    (updateState: boolean) => {
      generationRef.current += 1;
      releaseCapture();
      const client = clientRef.current;
      clientRef.current = null;
      client?.disconnect();
      transcriptRef.current.reset();
      if (updateState && mountedRef.current) {
        setPhase("idle");
        setError(null);
      }
    },
    [releaseCapture],
  );

  useEffect(() => {
    let cancelled = false;
    if (!supportsWebMicrophoneStreaming()) return undefined;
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
    return () => {
      mountedRef.current = false;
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

    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let worklet: AudioWorkletNode | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          autoGainControl: true,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      if (!mountedRef.current || generationRef.current !== generation) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      const AudioContextCtor = getAudioContextConstructor();
      try {
        context = new AudioContextCtor({ sampleRate: TARGET_SAMPLE_RATE_HZ });
      } catch {
        context = new AudioContextCtor();
      }
      if (context.state === "suspended") await context.resume();

      const client = new RealtimeCaptionClient({
        onCompleted: (event) => {
          if (generationRef.current !== generation) return;
          const finalText = event.text || transcriptRef.current.text;
          applyTranscript(finalText);
          releaseCapture();
          if (mountedRef.current) setPhase("idle");
        },
        onDisconnect: () => {
          if (generationRef.current !== generation) return;
          releaseCapture();
          if (clientRef.current === client) clientRef.current = null;
          if (mountedRef.current && phaseRef.current !== "error") {
            setPhase("idle");
          }
        },
        onError: (event) => {
          if (generationRef.current !== generation) return;
          releaseCapture();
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
          releaseCapture();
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
        stream.getTracks().forEach((track) => track.stop());
        if (context.state !== "closed") void context.close();
        return;
      }

      if (!context.audioWorklet) {
        throw new Error("AudioWorklet is unavailable in this browser.");
      }
      await context.audioWorklet.addModule("/audio-worklet.js");
      source = context.createMediaStreamSource(stream);
      worklet = new AudioWorkletNode(context, "audio-recorder-processor", {
        channelCount: 1,
        numberOfInputs: 1,
        numberOfOutputs: 0,
      });
      worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (generationRef.current !== generation) return;
        const samples = event.data;
        if (!(samples instanceof Float32Array) || !samples.length) return;
        const normalized = resampleLinear(
          samples,
          context?.sampleRate ?? TARGET_SAMPLE_RATE_HZ,
          TARGET_SAMPLE_RATE_HZ,
        );
        const pcm = floatTo16BitPcm(normalized);
        client.sendAudio(copyInt16Buffer(pcm));
      };
      source.connect(worklet);
      captureRef.current = { context, source, stream, worklet };
      setPhase("listening");
    } catch (cause) {
      worklet?.disconnect();
      source?.disconnect();
      stream?.getTracks().forEach((track) => track.stop());
      if (context && context.state !== "closed") void context.close();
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
  }, [applyTranscript, available, disabled, releaseCapture, value]);

  const stop = useCallback(async () => {
    const client = clientRef.current;
    if (phaseRef.current === "connecting") {
      resetSession(true);
      return;
    }
    if (!client || phaseRef.current !== "listening") return;
    releaseCapture();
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
  }, [releaseCapture, resetSession]);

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

export function supportsWebMicrophoneStreaming(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return false;
  }
  return Boolean(
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === "function" &&
    (typeof AudioContext !== "undefined" ||
      (window as Window & { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext) &&
    typeof AudioWorkletNode !== "undefined",
  );
}

function getAudioContextConstructor(): typeof AudioContext {
  const webkitAudioContext = (
    window as Window & { webkitAudioContext?: typeof AudioContext }
  ).webkitAudioContext;
  const constructor = window.AudioContext || webkitAudioContext;
  if (!constructor)
    throw new Error("Web Audio is unavailable in this browser.");
  return constructor;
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
  if (code === "permission_denied" || code === "NotAllowedError") {
    return "Microphone permission is required for voice input.";
  }
  if (code === "unauthorized") return "Sign in again to use voice input.";
  if (code === "session_limit_reached") {
    return "Voice input reached its time limit. You can edit the text or try again.";
  }
  return fallback || "Voice input is temporarily unavailable.";
}
