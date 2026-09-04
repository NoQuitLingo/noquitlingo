import {
  useRealtimeDictationViewModel,
  type RealtimeCaptionClientCallbacks,
  type RealtimeDictationCaptureAdapter,
  type RealtimeDictationPhase,
} from "@lumoralingo/shared";
import { useCallback, useMemo, useRef } from "react";

import {
  copyInt16Buffer,
  floatTo16BitPcm,
  resampleLinear,
} from "../api/realtime-caption-audio";
import {
  getRealtimeCaptionCapability,
  RealtimeCaptionClient,
} from "../api/realtime-captions";

interface UseRealtimeDictationOptions {
  disabled?: boolean;
  maxChars: number;
  onChange: (value: string) => void;
  sessionKey: string;
  value: string;
}

interface FlushWaiter {
  requestId: string;
  resolve: () => void;
  timeoutId: ReturnType<typeof setTimeout>;
}

interface WebMicrophoneCapture {
  context: AudioContext;
  flushWaiter: FlushWaiter | null;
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
const FLUSH_TIMEOUT_MS = 1_000;

export function useRealtimeDictation({
  disabled = false,
  maxChars,
  onChange,
  sessionKey,
  value,
}: UseRealtimeDictationOptions): RealtimeDictationViewModel {
  const captureRef = useRef<WebMicrophoneCapture | null>(null);
  const flushSequenceRef = useRef(0);

  const releaseCapture = useCallback(
    (expectedCapture?: WebMicrophoneCapture) => {
      const capture = captureRef.current;
      if (!capture || (expectedCapture && expectedCapture !== capture)) return;
      captureRef.current = null;
      if (capture.flushWaiter) {
        clearTimeout(capture.flushWaiter.timeoutId);
        capture.flushWaiter.resolve();
        capture.flushWaiter = null;
      }
      capture.worklet.port.onmessage = null;
      capture.worklet.disconnect();
      capture.source.disconnect();
      capture.stream.getTracks().forEach((track) => track.stop());
      if (capture.context.state !== "closed") void capture.context.close();
    },
    [],
  );

  const flushCapture = useCallback(
    (capture: WebMicrophoneCapture): Promise<void> =>
      new Promise((resolve) => {
        if (captureRef.current !== capture) {
          resolve();
          return;
        }
        const requestId = `flush-${++flushSequenceRef.current}`;
        const finish = () => {
          if (capture.flushWaiter?.requestId !== requestId) return;
          clearTimeout(capture.flushWaiter.timeoutId);
          capture.flushWaiter = null;
          resolve();
        };
        const timeoutId = setTimeout(finish, FLUSH_TIMEOUT_MS);
        capture.flushWaiter = { requestId, resolve: finish, timeoutId };
        capture.worklet.port.postMessage({
          type: "flush",
          request_id: requestId,
        });
      }),
    [],
  );

  const startCapture = useCallback(
    async (onAudio: (audio: ArrayBuffer) => void) => {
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
        const AudioContextCtor = getAudioContextConstructor();
        try {
          context = new AudioContextCtor({ sampleRate: TARGET_SAMPLE_RATE_HZ });
        } catch {
          context = new AudioContextCtor();
        }
        if (context.state === "suspended") await context.resume();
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
        const capture: WebMicrophoneCapture = {
          context,
          flushWaiter: null,
          source,
          stream,
          worklet,
        };
        worklet.port.onmessage = (event: MessageEvent<unknown>) => {
          const message = event.data;
          if (message instanceof Float32Array) {
            if (!message.length) return;
            const normalized = resampleLinear(
              message,
              context?.sampleRate ?? TARGET_SAMPLE_RATE_HZ,
              TARGET_SAMPLE_RATE_HZ,
            );
            onAudio(copyInt16Buffer(floatTo16BitPcm(normalized)));
            return;
          }
          if (
            typeof message === "object" &&
            message !== null &&
            (message as { type?: unknown }).type === "flushed" &&
            (message as { request_id?: unknown }).request_id ===
              capture.flushWaiter?.requestId
          ) {
            const waiter = capture.flushWaiter;
            waiter?.resolve();
          }
        };
        captureRef.current = capture;
        source.connect(worklet);
      } catch (error) {
        worklet?.disconnect();
        source?.disconnect();
        stream?.getTracks().forEach((track) => track.stop());
        if (context && context.state !== "closed") void context.close();
        throw error;
      }
    },
    [],
  );

  const stopCapture = useCallback(
    async ({ flush }: { flush: boolean }) => {
      const capture = captureRef.current;
      if (!capture) return;
      if (flush) await flushCapture(capture);
      releaseCapture(capture);
    },
    [flushCapture, releaseCapture],
  );

  const capture = useMemo<RealtimeDictationCaptureAdapter>(
    () => ({
      available: supportsWebMicrophoneStreaming(),
      start: startCapture,
      stop: stopCapture,
    }),
    [startCapture, stopCapture],
  );
  const createClient = useCallback(
    (callbacks: RealtimeCaptionClientCallbacks) =>
      new RealtimeCaptionClient(callbacks),
    [],
  );
  const loadCapability = useCallback(getRealtimeCaptionCapability, []);
  const viewModel = useRealtimeDictationViewModel({
    capture,
    createClient,
    disabled,
    loadCapability,
    maxChars,
    onChange,
    sessionKey,
    value,
  });

  return {
    ...viewModel.data,
    start: viewModel.actions.start,
    stop: viewModel.actions.stop,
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
  if (!constructor) {
    throw new Error("Web Audio is unavailable in this browser.");
  }
  return constructor;
}
