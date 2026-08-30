import {
  useRealtimeDictationViewModel,
  type RealtimeCaptionClientCallbacks,
  type RealtimeDictationCaptureAdapter,
  type RealtimeDictationPhase,
} from "@lumoralingo/shared";
import {
  requestRecordingPermissionsAsync,
  useAudioStream,
  type AudioStreamBuffer,
} from "expo-audio";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { AppState, Platform } from "react-native";

import {
  getRealtimeCaptionCapability,
  RealtimeCaptionClient,
} from "../../services/voice/RealtimeCaptionClient";
import { normalizePcm16Mono } from "../../services/voice/pcmAudio";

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
  const audioSinkRef = useRef<((audio: ArrayBuffer) => void) | null>(null);
  const handleAudioBuffer = useCallback((event: AudioStreamBuffer) => {
    const sink = audioSinkRef.current;
    if (!sink) return;
    const normalized = normalizePcm16Mono(
      event.data as ArrayBuffer,
      event.sampleRate,
      event.channels,
    );
    if (normalized.byteLength) sink(normalized);
  }, []);
  const { stream: audioStream } = useAudioStream({
    channels: 1,
    encoding: "int16",
    onBuffer: handleAudioBuffer,
    sampleRate: 16_000,
  });
  const audioStreamRef = useRef(audioStream);
  audioStreamRef.current = audioStream;

  const startCapture = useCallback(
    async (onAudio: (audio: ArrayBuffer) => void) => {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        throw Object.assign(new Error("Microphone permission is required."), {
          code: "permission_denied",
        });
      }
      audioSinkRef.current = onAudio;
      try {
        await audioStreamRef.current.start();
      } catch (error) {
        audioSinkRef.current = null;
        throw error;
      }
    },
    [],
  );
  const stopCapture = useCallback(async () => {
    try {
      await audioStreamRef.current.stop();
    } catch {
      // The OS may already have stopped capture after an interruption.
    } finally {
      audioSinkRef.current = null;
    }
  }, []);
  const capture = useMemo<RealtimeDictationCaptureAdapter>(
    () => ({
      available: Platform.OS !== "web",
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
  const cancel = viewModel.actions.cancel;

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") cancel();
    });
    return () => subscription.remove();
  }, [cancel]);

  return {
    ...viewModel.data,
    start: viewModel.actions.start,
    stop: viewModel.actions.stop,
  };
}
