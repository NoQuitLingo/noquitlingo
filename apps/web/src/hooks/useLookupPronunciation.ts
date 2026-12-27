import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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
import { TtsPlaybackSession } from "../utils/ttsAudio";
import {
  NanoPlaybackSession,
  webNanoPreparation,
} from "../services/NanoSpeechService";
import { useNanoPreparationStatus } from "@noquitlingo/shared/speech/nano/use-preparation";
import { reportWebActionFailure } from "../utils/actionFailureReporting";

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
  clientVoice = DEFAULT_NANO_VOICE,
  onStarted,
  automaticOwner,
}: LookupPronunciationOptions) {
  const activeServerProvider = source === "server" ? serverProvider : "default";
  const activeClientVoice =
    source === "client" ? clientVoice : DEFAULT_NANO_VOICE;
  const preparationStatus = useNanoPreparationStatus(webNanoPreparation);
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
  const pronunciationRequested = useRef(false);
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
      if (!enabled || !term || document.hidden) return;
      pronunciationRequested.current = true;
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
      if (source === "client" && webNanoPreparation.getStatus() !== "ready") {
        if (trigger === "explicit") {
          setPreparationRequested(true);
          setFailed(false);
          setFailureDescriptor(null);
          void webNanoPreparation.retry();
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
          if (serverSession) serverSession.stop();
          else clientSession?.stop();
        }
        setIsPlaying(false);
      };
      const finish = (error?: unknown) => {
        if (generation.current !== epoch) return;
        stop();
        if (error) {
          if (
            source === "client" &&
            webNanoPreparation.getStatus() !== "ready"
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
          reportWebActionFailure(error, {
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
      // Preserve the gesture before inference; do not await resume.
      clientSession?.unlock();
      void lease.ready
        .then(async () => {
          if (generation.current !== epoch || document.hidden) return;
          if (serverSession) {
            const handle = await serverSession.play(term, undefined, {
              language: capability.speechLocale,
              ...(activeServerProvider === "default"
                ? {}
                : { provider: activeServerProvider }),
            });
            if (generation.current !== epoch) return;
            const ended = handle.audio.onended;
            const errored = handle.audio.onerror;
            handle.audio.onended = (event) => {
              ended?.call(handle.audio, event);
              finish();
            };
            handle.audio.onerror = (event) => {
              if (typeof errored === "function")
                errored.call(handle.audio, event);
              finish(new Error("Server pronunciation failed"));
            };
          } else {
            await clientSession!.play(term, activeClientVoice, () => finish());
          }
          if (generation.current === epoch)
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
    pronunciationRequested.current = false;
    setFailed(false);
    setFailureDescriptor(null);
    setPreparationRequested(false);
    return () => stopOwned.current();
  }, [play, scopeKey]);
  // Provenance can finish later. It does not retire playback started explicitly
  // while waiting, or request the same word again when the catalog refreshes.
  useEffect(() => {
    if (autoPronounce && !pronunciationRequested.current) play("auto");
  }, [autoPronounce, play, scopeKey]);
  useEffect(() => {
    const hidden = () => {
      if (document.hidden) stopOwned.current();
    };
    const stop = () => stopOwned.current();
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", stop);
    };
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
