import {
  composeDictationDraft,
  stopShortAudio,
  type RealtimeDictationPhase,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  ExpoSpeechRecognitionModule,
  type SetCategoryOptions,
} from "expo-speech-recognition";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState, Platform } from "react-native";

import { suppressMobileHaptics } from "../../lib/mobileHaptics";
import { mobileAudioOwnership } from "../../services/MobileAudioOwnership";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import type { AiFeaturePermission } from "../ai-consent/useAiPermissions";
import { RecordingPermissionGate } from "./recordingPermissionGate";
import { resolveIosDictationLocale } from "./iosDictationLocale";

type NativeRecognizer = typeof ExpoSpeechRecognitionModule;
interface DictationRun {
  cancel: () => Promise<void>;
}
// The native recognizer is process-global. Wait for an aborted turn's end event
// before attaching another turn's listeners, including across modal remounts.
let activeRecognition: DictationRun | null = null;

interface UseNativeDictationOptions {
  disabled?: boolean;
  maxChars: number;
  onChange: (value: string) => void;
  /** Accepted final draft only; never emitted for cancelled or failed runs. */
  onComplete?: (value: string) => void;
  permission: AiFeaturePermission;
  sessionKey: string;
  speechLocale?: string;
  value: string;
}

export interface NativeDictationViewModel {
  available: boolean;
  canStart: boolean;
  error: string | null;
  isActive: boolean;
  phase: RealtimeDictationPhase;
  start: () => Promise<void>;
  stop: () => Promise<void>;
}

const waitForAppActive = () => {
  if (AppState.currentState === "active") return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      subscription.remove();
      if (error) reject(error);
      else resolve();
    };
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") finish();
    });
    const timer = setTimeout(
      () => finish(new Error("Voice input was interrupted")),
      30_000,
    );
  });
};

/**
 * Apple recognition for iOS lookup dictation; Android uses the backend adapter.
 * Requires a rebuilt iOS client with the speech recognition module and permissions.
 * No caption-capability request, backend audio upload, or automatic fallback.
 */
export function useNativeDictation({
  disabled = false,
  maxChars,
  onChange,
  onComplete,
  permission: { allowed, canUse, confirm },
  sessionKey,
  speechLocale = "en-US",
  value,
}: UseNativeDictationOptions): NativeDictationViewModel {
  const { t } = useI18n();
  const recognizer: NativeRecognizer | null =
    Platform.OS === "ios" || Platform.OS === "android"
      ? ExpoSpeechRecognitionModule
      : null;
  const [available, setAvailable] = useState(
    () => recognizer?.isRecognitionAvailable() ?? false,
  );
  const [phase, setPhase] = useState<RealtimeDictationPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const phaseRef = useRef<RealtimeDictationPhase>("idle");
  const mountedRef = useRef(true);
  const generation = useRef(0);
  const currentKey = useRef(sessionKey);
  currentKey.current = sessionKey;
  const runRef = useRef<DictationRun | null>(null);
  const stopListeningRef = useRef<() => void>(() => undefined);
  const permissionGate = useMemo(
    () =>
      recognizer
        ? new RecordingPermissionGate({
            getAppState: () => AppState.currentState,
            getPermission: () => recognizer.getPermissionsAsync(),
            requestPermission: () => recognizer.requestPermissionsAsync(),
            waitForActive: waitForAppActive,
          })
        : null,
    [recognizer],
  );

  const updatePhase = useCallback((next: RealtimeDictationPhase) => {
    phaseRef.current = next;
    if (mountedRef.current) setPhase(next);
  }, []);

  const cancel = useCallback(() => {
    generation.current += 1;
    void runRef.current?.cancel();
    updatePhase("idle");
  }, [updatePhase]);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generation.current += 1;
      void runRef.current?.cancel();
    };
  }, []);

  useLayoutEffect(() => {
    cancel();
    setError(null);
  }, [cancel, sessionKey, speechLocale]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        setAvailable(recognizer?.isRecognitionAvailable() ?? false);
      } else if (
        state === "background" &&
        permissionGate?.shouldCancelForAppState(state)
      ) {
        // iOS system UI briefly makes the app inactive without backgrounding it.
        cancel();
      }
    });
    return () => subscription.remove();
  }, [cancel, permissionGate, recognizer]);

  useLayoutEffect(() => {
    if (disabled || !allowed) cancel();
  }, [allowed, cancel, disabled]);

  const start = useCallback(async () => {
    if (
      !recognizer ||
      !permissionGate ||
      !available ||
      !canUse() ||
      disabled ||
      value.length >= maxChars ||
      (phaseRef.current !== "idle" && phaseRef.current !== "error")
    )
      return;

    const epoch = ++generation.current;
    const isCurrentRun = () =>
      mountedRef.current &&
      generation.current === epoch &&
      currentKey.current === sessionKey;
    const current = () => isCurrentRun() && canUse();
    setError(null);
    updatePhase("connecting");

    const fail = (code: string) => {
      if (!current()) return;
      // Never report native messages, transcripts, or question text.
      reportMobileActionFailure(
        Object.assign(new Error("Native voice input failed"), { code }),
        { operation: "lookup.dictation.native", severity: "warning" },
      );
      void runRef.current?.cancel();
      setError(
        code === "permission_denied" || code === "not-allowed"
          ? t("dictionary:conversation.voicePermissionDenied")
          : code === "no-speech"
            ? t("dictionary:conversation.voiceNoSpeech")
            : code === "language-not-supported"
              ? t("dictionary:conversation.voiceLanguageUnavailable")
              : t("dictionary:conversation.voiceError"),
      );
      updatePhase("error");
    };

    try {
      if (!(await confirm()) || !current()) {
        if (isCurrentRun()) cancel();
        return;
      }
      let recognitionLocale = speechLocale;
      if (Platform.OS === "ios") {
        const { locales } = await recognizer.getSupportedLocales({});
        if (!current()) return;
        const supportedLocale = resolveIosDictationLocale(
          speechLocale,
          locales,
        );
        if (!supportedLocale) {
          fail("language-not-supported");
          return;
        }
        recognitionLocale = supportedLocale;
      }
      await permissionGate.prepare(current);
      if (!current()) return;
      await stopShortAudio();
      if (!current()) return;
      await mobileAudioOwnership.pauseActive();
      if (!current()) return;
      await activeRecognition?.cancel();
      if (!current()) return;
      if ((await recognizer.getStateAsync()) !== "inactive") {
        fail("busy");
        return;
      }
      if (!current()) return;
      await waitForAppActive();
      if (!current()) return;

      const ownerGeneration = mobileAudioOwnership.getSnapshot()?.generation;
      const audioSession: SetCategoryOptions | null =
        Platform.OS === "ios"
          ? recognizer.getAudioSessionCategoryAndOptionsIOS()
          : null;
      const releaseHaptics = suppressMobileHaptics();
      const subscriptions: { remove: () => void }[] = [];
      let cancelled = false;
      let started = false;
      let receivedSpeech = false;
      let completedDraft = value;
      let finished = false;
      let timer: ReturnType<typeof setTimeout>;
      let resolveEnded!: () => void;
      const ended = new Promise<void>((resolve) => {
        resolveEnded = resolve;
      });
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        subscriptions.forEach((subscription) => subscription.remove());
        releaseHaptics();
        if (
          audioSession &&
          mobileAudioOwnership.getSnapshot()?.generation === ownerGeneration
        ) {
          try {
            recognizer.setCategoryIOS(audioSession);
          } catch {
            // An interruption/new audio owner must not block capture cleanup.
          }
        }
        if (activeRecognition === run) activeRecognition = null;
        if (runRef.current === run) runRef.current = null;
        const accepted = current() && !cancelled;
        if (accepted) updatePhase("idle");
        resolveEnded();
        if (accepted && receivedSpeech) onComplete?.(completedDraft);
      };
      const run: DictationRun = {
        cancel: () => {
          if (!cancelled && !finished) {
            cancelled = true;
            clearTimeout(timer);
            timer = setTimeout(finish, 3_000);
            try {
              recognizer.abort();
            } catch {
              finish();
            }
          }
          return ended;
        },
      };
      activeRecognition = run;
      runRef.current = run;
      const acceptsResult = () => current() && started && !cancelled;
      const stopListening = () => {
        if (!acceptsResult()) return;
        updatePhase("finalizing");
        clearTimeout(timer);
        timer = setTimeout(() => fail("recognition_timeout"), 8_000);
        try {
          recognizer.stop();
        } catch {
          fail("recognition_stop_failed");
        }
      };
      stopListeningRef.current = stopListening;
      subscriptions.push(
        recognizer.addListener("start", () => {
          if (!current() || cancelled) return;
          started = true;
          clearTimeout(timer);
          timer = setTimeout(stopListening, 60_000);
          updatePhase("listening");
        }),
        recognizer.addListener("result", (event) => {
          if (!acceptsResult()) return;
          const transcript = event.results[0]?.transcript;
          if (transcript?.trim()) {
            receivedSpeech = true;
            // Native partial results replace the hypothesis, not append it.
            completedDraft = composeDictationDraft(value, transcript, maxChars);
            onChange(completedDraft);
          }
        }),
        recognizer.addListener("audioend", () => {
          if (!acceptsResult()) return;
          updatePhase("finalizing");
          clearTimeout(timer);
          timer = setTimeout(() => fail("recognition_timeout"), 8_000);
        }),
        recognizer.addListener("error", (event) => {
          if (!current() || cancelled) return;
          if (event.error === "no-speech" && receivedSpeech) {
            // iOS can report no-speech after useful partial results. Keep them
            // editable rather than treating the completed turn as a failure.
            void run.cancel();
            updatePhase("idle");
            onComplete?.(completedDraft);
          } else {
            fail(event.error);
          }
        }),
        recognizer.addListener("end", () => {
          // Ignore a previous native task's queued end before this task starts.
          if (started || cancelled) finish();
        }),
      );
      timer = setTimeout(() => fail("recognition_start_timeout"), 15_000);
      // System recognition may use the OS provider's network service. There is
      // no backend fallback, persistent recording, or automatic question send.
      recognizer.start({
        lang: recognitionLocale,
        interimResults: true,
        maxAlternatives: 1,
        // Avoid iOS's three-second silence timer; Stop/the bound above ends capture.
        continuous: Platform.OS === "ios",
        recordingOptions: { persist: false },
      });
    } catch (cause) {
      const code = (cause as { code?: unknown })?.code;
      fail(typeof code === "string" ? code : "recognition_start_failed");
    }
  }, [
    available,
    canUse,
    cancel,
    confirm,
    disabled,
    maxChars,
    onChange,
    onComplete,
    permissionGate,
    recognizer,
    sessionKey,
    speechLocale,
    t,
    updatePhase,
    value,
  ]);

  const stop = useCallback(async () => {
    if (phaseRef.current === "connecting") cancel();
    else if (phaseRef.current === "listening") stopListeningRef.current();
  }, [cancel]);
  const isActive =
    phase === "connecting" || phase === "listening" || phase === "finalizing";
  return {
    available: allowed && available,
    canStart:
      allowed && available && !disabled && !isActive && value.length < maxChars,
    error,
    isActive,
    phase,
    start,
    stop,
  };
}
