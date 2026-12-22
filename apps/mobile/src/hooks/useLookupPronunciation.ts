import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import { isUsageErrorCode } from "@noquitlingo/api";
import type { MessageDescriptor } from "@noquitlingo/i18n";
import {
  claimShortAudio,
  getActionFailureFeedback,
  lookupPronunciationCapability,
} from "@noquitlingo/shared";
import type {
  LookupPronunciationSource,
  LookupPronunciationServerProvider,
} from "@noquitlingo/shared";
import {
  DEFAULT_NANO_VOICE,
  type NanoVoiceId,
} from "@noquitlingo/shared/speech/nano/catalog";
import { useSettingsStore } from "@noquitlingo/store";
import {
  NanoPlaybackSession,
  nativeNanoPreparation,
} from "../services/NanoSpeechService";
import { useNanoPreparationStatus } from "@noquitlingo/shared/speech/nano/use-preparation";
import { TtsPlaybackSession } from "../utils/ttsAudio";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";

type PronunciationTrigger = "explicit" | "auto";
interface LookupPronunciationOptions {
  learningLanguage?: string | null;
  text: string | null;
  enabled: boolean;
  scopeKey: string;
  autoPronounce?: boolean;
  source?: LookupPronunciationSource;
  serverProvider?: LookupPronunciationServerProvider;
  clientVoice?: NanoVoiceId;
  onStarted?: (text: string, trigger: PronunciationTrigger) => void;
  automaticOwner?: { denied: boolean };
}
let stopActivePronunciation: (() => void) | null = null;
const PREPARATION_FAILURE: MessageDescriptor = {
  id: "settings:lookupPronunciation.preparationFailed",
};

export function useLookupPronunciation({
  learningLanguage = "en",
  text,
  enabled,
  scopeKey,
  autoPronounce = false,
  source = "client",
  serverProvider = "default",
  clientVoice,
  onStarted,
  automaticOwner,
}: LookupPronunciationOptions) {
  const savedVoice = useSettingsStore(
    (state) => state.lookupPronunciationClientVoice,
  );
  const activeClientVoice =
    source === "client"
      ? (clientVoice ?? savedVoice ?? DEFAULT_NANO_VOICE)
      : DEFAULT_NANO_VOICE;
  const activeServerProvider = source === "server" ? serverProvider : "default";
  const preparationStatus = useNanoPreparationStatus(nativeNanoPreparation);
  const { speechLocale } = lookupPronunciationCapability(
    learningLanguage,
    source,
    activeClientVoice,
  );
  const [preparationRequested, setPreparationRequested] = useState(false);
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
    (trigger: PronunciationTrigger = "explicit", selection = text) => {
      if (trigger === "auto" && source === "server" && automatic.denied) return;
      const term = selection?.trim();
      if (!enabled || !term || AppState.currentState !== "active") return;
      const capability = lookupPronunciationCapability(
        learningLanguage,
        source,
        activeClientVoice,
      );
      if (!capability.available) {
        if (
          trigger === "explicit" &&
          capability.reason === "temporarily_unavailable"
        ) {
          setFailed(true);
          setFailureDescriptor({ id: "errors:connection.message" });
        }
        return;
      }
      // Read readiness imperatively: completion must not replay a previously selected word.
      if (
        source === "client" &&
        nativeNanoPreparation.getStatus() !== "ready"
      ) {
        if (trigger === "explicit") {
          setPreparationRequested(true);
          setFailed(false);
          setFailureDescriptor(null);
          void nativeNanoPreparation.retry();
        }
        return;
      }
      stopOwned.current();
      setFailed(false);
      setFailureDescriptor(null);
      const epoch = ++generation.current;
      const serverSession =
        source === "server" ? new TtsPlaybackSession() : null;
      const clientSession =
        source === "client" ? new NanoPlaybackSession(learningLanguage) : null;
      const stop = () => {
        if (generation.current !== epoch) return;
        generation.current += 1;
        releaseShortAudio.current();
        if (stopActivePronunciation === stop) {
          stopActivePronunciation = null;
          const stopped = serverSession
            ? serverSession.stop()
            : clientSession?.stop();
          const settled = Promise.resolve(stopped).catch((error) => {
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
          if (
            source === "client" &&
            nativeNanoPreparation.getStatus() !== "ready"
          ) {
            setPreparationRequested(trigger === "explicit");
            return;
          }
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
      void lease.ready
        .then(async () => {
          if (
            generation.current !== epoch ||
            AppState.currentState !== "active"
          )
            return;
          if (serverSession) {
            await serverSession.play(
              term,
              {
                language: capability.speechLocale,
                ...(activeServerProvider === "default"
                  ? {}
                  : { provider: activeServerProvider }),
              },
              () => finish(),
            );
          } else {
            await clientSession!.play(term, activeClientVoice, (error) =>
              finish(error),
            );
          }
          if (generation.current !== epoch) return;
          onStartedRef.current?.(term, trigger);
        })
        .catch((error) => {
          if (error instanceof Error && error.name === "AbortError") finish();
          else finish(error);
        });
    },
    [
      enabled,
      text,
      learningLanguage,
      source,
      activeServerProvider,
      activeClientVoice,
      automatic,
    ],
  );

  useEffect(() => {
    setFailed(false);
    setFailureDescriptor(null);
    setPreparationRequested(false);
    if (autoPronounce) play("auto");
    return () => stopOwned.current();
  }, [autoPronounce, enabled, play, scopeKey]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") stopOwned.current();
    });
    return () => subscription.remove();
  }, []);
  const stop = useCallback(() => stopOwned.current(), []);
  const preparationFailed =
    source === "client" &&
    preparationRequested &&
    preparationStatus === "error";
  return {
    hasVoice: speechLocale !== null,
    play,
    stop,
    isPlaying,
    failed: failed || preparationFailed,
    failureDescriptor: preparationFailed
      ? PREPARATION_FAILURE
      : failureDescriptor,
    preparationStatus: source === "client" ? preparationStatus : undefined,
  };
}
