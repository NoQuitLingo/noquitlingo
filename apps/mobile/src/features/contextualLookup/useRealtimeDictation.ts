import { suppressMobileHaptics } from "../../lib/mobileHaptics";
import {
  useRealtimeDictationViewModel,
  type RealtimeCaptionClientCallbacks,
  type RealtimeDictationCaptureAdapter,
  type RealtimeDictationPhase,
} from "@lumoralingo/shared";
import {
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  useAudioStream,
  type AudioStreamBuffer,
} from "expo-audio";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";

import {
  beginPreviewDiagnostics,
  type PreviewDiagnosticsHandle,
} from "../diagnostics/previewDiagnostics";
import { createLookupDictationClient } from "../../services/voice/RealtimeCaptionClient";
import { normalizePcm16Mono } from "../../services/voice/pcmAudio";
import type { AiFeaturePermission } from "../ai-consent/useAiPermissions";
import { RecordingPermissionGate } from "./recordingPermissionGate";

interface UseRealtimeDictationOptions {
  disabled?: boolean;
  maxChars: number;
  onChange: (value: string) => void;
  permission: AiFeaturePermission;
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

const errorKind = (error: unknown) => {
  const candidate = error as
    { code?: unknown; name?: unknown } | null | undefined;
  if (typeof candidate?.code === "string") return candidate.code;
  if (typeof candidate?.name === "string") return candidate.name;
  return "unknown_error";
};

const waitForAppActive = () => {
  if (AppState.currentState === "active") return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      subscription.remove();
      if (error) reject(error);
      else resolve();
    };
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") finish();
    });
    const timer = setTimeout(() => {
      finish(
        Object.assign(new Error("Voice input was interrupted."), {
          code: "app_inactive",
        }),
      );
    }, 30_000);
  });
};

/** Android lookup dictation; iOS uses its own Apple Speech adapter. */
export function useRealtimeDictation({
  disabled = false,
  maxChars,
  onChange,
  permission: { allowed, canUse, confirm },
  sessionKey,
  value,
}: UseRealtimeDictationOptions): RealtimeDictationViewModel {
  const diagnosticsRef = useRef<PreviewDiagnosticsHandle | null>(null);
  const outcomeRef = useRef("idle");
  const partialCountRef = useRef(0);
  const finalCountRef = useRef(0);
  const audioStatsRef = useRef({ frames: 0, bytes: 0 });
  const audioSinkRef = useRef<((audio: ArrayBuffer) => void) | null>(null);

  const recordDiagnostic = useCallback(
    (
      name: string,
      input: Parameters<PreviewDiagnosticsHandle["record"]>[1] = {},
    ) => diagnosticsRef.current?.record(name, input),
    [],
  );

  const endDiagnostics = useCallback((outcome: string) => {
    const diagnostics = diagnosticsRef.current;
    diagnosticsRef.current = null;
    if (diagnostics) void diagnostics.end(outcome);
  }, []);

  const permissionGate = useMemo(
    () =>
      new RecordingPermissionGate({
        getAppState: () => AppState.currentState,
        getPermission: getRecordingPermissionsAsync,
        requestPermission: requestRecordingPermissionsAsync,
        waitForActive: waitForAppActive,
        onDiagnostic: (event) => {
          recordDiagnostic(event.name, {
            elapsedMs: event.elapsedMs,
            dimensions: {
              permission_status: event.permissionStatus,
              error_kind: event.errorKind,
            },
          });
        },
      }),
    [recordDiagnostic],
  );

  const handleAudioBuffer = useCallback(
    (event: AudioStreamBuffer) => {
      const sink = audioSinkRef.current;
      if (!sink || !canUse()) return;
      const normalized = normalizePcm16Mono(
        event.data as ArrayBuffer,
        event.sampleRate,
        event.channels,
      );
      if (!normalized.byteLength) return;
      audioStatsRef.current.frames += 1;
      audioStatsRef.current.bytes += normalized.byteLength;
      if (audioStatsRef.current.frames === 1) {
        recordDiagnostic("capture.first_audio", {
          measurements: {
            bytes: normalized.byteLength,
            input_sample_rate_hz: event.sampleRate,
            input_channels: event.channels,
          },
        });
      }
      sink(normalized);
    },
    [canUse, recordDiagnostic],
  );
  const { stream: audioStream } = useAudioStream({
    channels: 1,
    encoding: "int16",
    onBuffer: handleAudioBuffer,
    sampleRate: 16_000,
  });
  const captureHapticsRef = useRef<(() => void) | null>(null);
  const audioStreamRef = useRef(audioStream);
  audioStreamRef.current = audioStream;

  const startCapture = useCallback(
    async (onAudio: (audio: ArrayBuffer) => void) => {
      if (!canUse()) throw new Error("Dictation permission changed");
      audioSinkRef.current = onAudio;
      recordDiagnostic("capture.start", {
        dimensions: { capture_state: "starting" },
      });
      const releaseHaptics = suppressMobileHaptics();
      captureHapticsRef.current = releaseHaptics;
      try {
        await audioStreamRef.current.start();
        recordDiagnostic("capture.started", {
          dimensions: { capture_state: "started" },
        });
      } catch (error) {
        releaseHaptics();
        if (captureHapticsRef.current === releaseHaptics)
          captureHapticsRef.current = null;
        audioSinkRef.current = null;
        recordDiagnostic("capture.error", {
          dimensions: {
            capture_state: "start_failed",
            error_kind: errorKind(error),
          },
        });
        throw error;
      }
    },
    [canUse, recordDiagnostic],
  );
  const stopCapture = useCallback(
    async ({ flush }: { flush: boolean }) => {
      const releaseHaptics = captureHapticsRef.current;
      captureHapticsRef.current = null;
      try {
        await audioStreamRef.current.stop();
      } catch (error) {
        recordDiagnostic("capture.stop_error", {
          dimensions: { error_kind: errorKind(error) },
        });
      } finally {
        releaseHaptics?.();
        audioSinkRef.current = null;
        recordDiagnostic("capture.stopped", {
          dimensions: { capture_state: "stopped" },
          measurements: {
            flush_requested: flush,
            audio_frames: audioStatsRef.current.frames,
            audio_bytes: audioStatsRef.current.bytes,
          },
        });
      }
    },
    [recordDiagnostic],
  );
  const capture = useMemo<RealtimeDictationCaptureAdapter>(
    () => ({
      available: Platform.OS === "android" && allowed,
      prepare: async (isCurrent) => {
        if (!(await confirm())) throw new Error("Dictation permission changed");
        if (!isCurrent()) return;
        await permissionGate.prepare(() => isCurrent() && canUse());
        if (!isCurrent()) return;
        await waitForAppActive();
        if (!canUse()) throw new Error("Dictation permission changed");
      },
      start: startCapture,
      stop: stopCapture,
    }),
    [allowed, canUse, confirm, permissionGate, startCapture, stopCapture],
  );
  const createClient = useCallback(
    (callbacks: RealtimeCaptionClientCallbacks) =>
      createLookupDictationClient(
        {
          ...callbacks,
          onCompleted: (event) => {
            outcomeRef.current = "completed";
            recordDiagnostic("transcript.completed", {
              dimensions: { completion_reason: event.reason },
              measurements: {
                partial_events: partialCountRef.current,
                final_events: finalCountRef.current,
              },
            });
            callbacks.onCompleted?.(event);
          },
          onDisconnect: () => {
            if (outcomeRef.current === "idle") {
              outcomeRef.current = "disconnected";
            }
            recordDiagnostic("socket.disconnected");
            callbacks.onDisconnect?.();
          },
          onError: (event) => {
            outcomeRef.current = "error";
            recordDiagnostic("socket.error", {
              dimensions: { error_kind: event.code },
              measurements: { retryable: event.retryable },
            });
            callbacks.onError?.(event);
          },
          onFinal: (event) => {
            finalCountRef.current += 1;
            if (finalCountRef.current === 1) {
              recordDiagnostic("transcript.first_final", {
                measurements: { segment_id: event.segment_id },
              });
            }
            callbacks.onFinal?.(event);
          },
          onInputEnded: (reason) => {
            recordDiagnostic("input.ended", {
              dimensions: { completion_reason: reason },
            });
            callbacks.onInputEnded?.(reason);
          },
          onPartial: (event) => {
            partialCountRef.current += 1;
            if (partialCountRef.current === 1) {
              recordDiagnostic("transcript.first_partial", {
                measurements: {
                  revision: event.revision,
                  segment_id: event.segment_id,
                },
              });
            }
            callbacks.onPartial?.(event);
          },
          onStateChange: (state) => {
            recordDiagnostic("socket.state", {
              dimensions: { socket_state: state },
            });
            callbacks.onStateChange?.(state);
          },
        },
        canUse,
      ),
    [canUse, recordDiagnostic],
  );
  const viewModel = useRealtimeDictationViewModel({
    capture,
    createClient,
    disabled: disabled || !allowed,
    feature: "lookup_dictation",
    maxChars,
    onChange,
    sessionKey,
    value,
  });
  const cancel = viewModel.actions.cancel;

  useLayoutEffect(() => {
    if (disabled || !allowed) cancel();
  }, [allowed, cancel, disabled]);

  useEffect(() => {
    const subscription = AppState.addEventListener(
      "change",
      (state: AppStateStatus) => {
        // Permission/system UI may briefly make iOS inactive without backgrounding it.
        const shouldCancel =
          state === "background" &&
          permissionGate.shouldCancelForAppState(state);
        recordDiagnostic("dictation.app_state", {
          dimensions: { app_state: state },
          measurements: { cancellation_required: shouldCancel },
        });
        if (shouldCancel) {
          outcomeRef.current = "app_background";
          cancel();
        }
      },
    );
    return () => subscription.remove();
  }, [cancel, permissionGate, recordDiagnostic]);

  const previousPhaseRef = useRef(viewModel.data.phase);
  useEffect(() => {
    const previous = previousPhaseRef.current;
    const current = viewModel.data.phase;
    previousPhaseRef.current = current;
    if (previous === current) return;
    recordDiagnostic("dictation.phase", {
      dimensions: { phase: current },
    });
    if (current === "error") {
      endDiagnostics("error");
    } else if (current === "idle" && previous !== "idle") {
      endDiagnostics(outcomeRef.current);
    }
  }, [endDiagnostics, recordDiagnostic, viewModel.data.phase]);

  useEffect(
    () => () => {
      endDiagnostics("unmount");
    },
    [endDiagnostics],
  );

  const start = useCallback(async () => {
    if (!canUse() || !viewModel.data.canStart) return;
    endDiagnostics("restart");
    outcomeRef.current = "idle";
    partialCountRef.current = 0;
    finalCountRef.current = 0;
    audioStatsRef.current = { frames: 0, bytes: 0 };
    diagnosticsRef.current = beginPreviewDiagnostics({
      module: "voice_dictation",
      subjectId: sessionKey,
      subjectType: "contextual_lookup",
    });
    recordDiagnostic("dictation.start", {
      dimensions: { trigger: "mic_button" },
    });
    await viewModel.actions.start();
  }, [
    canUse,
    endDiagnostics,
    recordDiagnostic,
    sessionKey,
    viewModel.actions,
    viewModel.data.canStart,
  ]);

  const stop = useCallback(async () => {
    outcomeRef.current = "user_stop";
    recordDiagnostic("dictation.stop", {
      dimensions: { trigger: "mic_button" },
    });
    await viewModel.actions.stop();
  }, [recordDiagnostic, viewModel.actions]);

  return {
    ...viewModel.data,
    available: allowed && viewModel.data.available,
    start,
    stop,
  };
}
