import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import * as Speech from "expo-speech";

import { isUsageErrorCode } from "@lumoralingo/api";
import type { MessageDescriptor } from "@lumoralingo/i18n";
import { claimShortAudio, getActionFailureFeedback } from "@lumoralingo/shared";
import type {
  LookupPronunciationSource,
  LookupPronunciationServerProvider,
} from "@lumoralingo/shared";
import { TtsPlaybackSession } from "../utils/ttsAudio";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";

type PronunciationTrigger = "explicit" | "auto";
interface LookupPronunciationOptions {
  text: string | null;
  enabled: boolean;
  scopeKey: string;
  autoPronounce?: boolean;
  source?: LookupPronunciationSource;
  serverProvider?: LookupPronunciationServerProvider;
  onStarted?: (text: string, trigger: PronunciationTrigger) => void;
  automaticOwner?: { denied: boolean };
}

let stopActivePronunciation: (() => void) | null = null;
// Native stop is asynchronous. Serialize stop/start admission so a late stop
// from an older lookup cannot silence the new utterance.
let speechWork: Promise<void> = Promise.resolve();
function enqueueSpeech(work: () => Promise<void> | void): Promise<void> {
  const pending = speechWork.then(work, work);
  speechWork = pending.catch(() => undefined);
  return pending;
}

export function useLookupPronunciation({
  text,
  enabled,
  scopeKey,
  autoPronounce = false,
  source = "client",
  serverProvider = "default",
  onStarted,
  automaticOwner,
}: LookupPronunciationOptions) {
  const activeServerProvider = source === "server" ? serverProvider : "default";
  const [isPlaying, setIsPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [failureDescriptor, setFailureDescriptor] =
    useState<MessageDescriptor | null>(null);
  const generation = useRef(0);
  const localAutomaticOwner = useRef({ denied: false });
  const automatic = automaticOwner ?? localAutomaticOwner.current;
  const stopOwned = useRef<() => void>(() => undefined);
  const releaseShortAudio = useRef<() => void>(() => undefined);
  const onStartedRef = useRef(onStarted);
  useLayoutEffect(() => {
    onStartedRef.current = onStarted;
  }, [onStarted]);

  const play = useCallback(
    (trigger: PronunciationTrigger = "explicit") => {
      if (trigger === "auto" && source === "server" && automatic.denied) return;
      const term = text?.trim();
      if (!enabled || !term || AppState.currentState !== "active") return;

      stopOwned.current();
      setFailed(false);
      setFailureDescriptor(null);
      const epoch = ++generation.current;
      const serverSession =
        source === "server" ? new TtsPlaybackSession() : null;
      const stop = () => {
        if (generation.current !== epoch) return;
        generation.current += 1;
        releaseShortAudio.current();
        if (stopActivePronunciation === stop) {
          stopActivePronunciation = null;
          const stopped = serverSession
            ? serverSession.stop()
            : enqueueSpeech(() => Speech.stop());
          const settled = stopped.catch((error) => {
            reportMobileActionFailure(error, {
              operation: "lookup.pronunciation.stop",
              severity: "warning",
            });
          });
          setIsPlaying(false);
          return settled;
        }
        setIsPlaying(false);
      };
      const finish = (error?: unknown) => {
        if (generation.current !== epoch) return;
        generation.current += 1;
        releaseShortAudio.current();
        if (stopActivePronunciation === stop) stopActivePronunciation = null;
        setIsPlaying(false);
        if (error) {
          if (isUsageErrorCode((error as { code?: unknown })?.code))
            automatic.denied = true;
          setFailed(trigger === "explicit");
          if (
            trigger === "explicit" &&
            isUsageErrorCode((error as { code?: unknown })?.code)
          )
            setFailureDescriptor(
              getActionFailureFeedback(error).messageDescriptor,
            );
          reportMobileActionFailure(error, {
            operation: "lookup.pronunciation.play",
            severity: trigger === "auto" ? "warning" : "error",
          });
        }
      };
      stopOwned.current = stop;
      const lease = claimShortAudio(stop);
      releaseShortAudio.current = lease.release;
      stopActivePronunciation = stop;
      setIsPlaying(true);

      if (serverSession) {
        void lease.ready
          .then(() => speechWork)
          .then(async () => {
            if (
              generation.current !== epoch ||
              AppState.currentState !== "active"
            )
              return;
            await serverSession.play(
              term,
              activeServerProvider === "default"
                ? {}
                : { provider: activeServerProvider },
              () => finish(),
            );
            if (generation.current !== epoch) return;
            onStartedRef.current?.(term, trigger);
          })
          .catch((error) => {
            if (error instanceof Error && error.name === "AbortError") finish();
            else finish(error);
          });
        return;
      }

      void enqueueSpeech(async () => {
        await lease.ready;
        await Speech.stop();
        if (
          generation.current !== epoch ||
          AppState.currentState !== "active"
        ) {
          finish();
          return;
        }
        Speech.speak(term, {
          language: "en-US",
          // Let iOS own interruption/ducking instead of changing the podcast or
          // audiobook player's application audio session.
          useApplicationAudioSession: false,
          onStart: () => {
            if (generation.current === epoch)
              onStartedRef.current?.(term, trigger);
          },
          onDone: () => finish(),
          onStopped: () => finish(),
          onError: () => finish(new Error("Platform pronunciation failed")),
        });
      }).catch((error) => finish(error));
    },
    [enabled, text, source, activeServerProvider, automatic],
  );

  useEffect(() => {
    setFailed(false);
    setFailureDescriptor(null);
    if (autoPronounce) play("auto");
    return () => stopOwned.current();
  }, [autoPronounce, enabled, play, scopeKey]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") stopOwned.current();
    });
    return () => subscription.remove();
  }, []);

  return { play, isPlaying, failed, failureDescriptor };
}
