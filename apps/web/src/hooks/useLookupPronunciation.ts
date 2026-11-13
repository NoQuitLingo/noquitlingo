import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { isUsageErrorCode } from "@lumoralingo/api";
import type { MessageDescriptor } from "@lumoralingo/i18n";
import { claimShortAudio, getActionFailureFeedback } from "@lumoralingo/shared";
import type {
  LookupPronunciationSource,
  LookupPronunciationServerProvider,
} from "@lumoralingo/shared";
import { TtsPlaybackSession } from "../utils/ttsAudio";
import { reportWebActionFailure } from "../utils/actionFailureReporting";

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

// Browser speech has one global queue. An obsolete inspector must never cancel
// the utterance owned by a newer inspector.
let stopActivePronunciation: (() => void) | null = null;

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
      if (!enabled || !term || document.hidden) return;

      stopOwned.current();
      setFailed(false);
      setFailureDescriptor(null);
      const epoch = ++generation.current;
      const synthesis = window.speechSynthesis;
      const serverSession =
        source === "server" ? new TtsPlaybackSession() : null;
      let utterance: SpeechSynthesisUtterance | null = null;
      const stop = () => {
        if (generation.current !== epoch) return;
        generation.current += 1;
        releaseShortAudio.current();
        if (utterance) {
          utterance.onstart = null;
          utterance.onend = null;
          utterance.onerror = null;
        }
        if (stopActivePronunciation === stop) {
          stopActivePronunciation = null;
          if (serverSession) serverSession.stop();
          else synthesis?.cancel();
        }
        setIsPlaying(false);
      };
      const finish = (error?: unknown) => {
        if (generation.current !== epoch) return;
        stop();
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
          reportWebActionFailure(error, {
            operation: "lookup.pronunciation.play",
            severity: trigger === "auto" ? "warning" : "error",
          });
        }
      };
      stopOwned.current = stop;
      releaseShortAudio.current = claimShortAudio(stop).release;

      if (serverSession) {
        stopActivePronunciation = stop;
        setIsPlaying(true);
        void serverSession
          .play(
            term,
            undefined,
            activeServerProvider === "default"
              ? {}
              : { provider: activeServerProvider },
          )
          .then((handle) => {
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
            onStartedRef.current?.(term, trigger);
          })
          .catch((error) => {
            if (error instanceof Error && error.name === "AbortError") finish();
            else finish(error);
          });
        return;
      }

      try {
        if (!synthesis || typeof SpeechSynthesisUtterance === "undefined") {
          throw new Error("Platform speech is unavailable");
        }
        utterance = new SpeechSynthesisUtterance(term);
        utterance.lang = "en-US";
        const voices = synthesis.getVoices();
        const english = voices.filter((voice) =>
          /^en(?:-|_)/i.test(voice.lang),
        );
        if (voices.length && !english.length) {
          throw new Error("An English speech voice is unavailable");
        }
        const voice =
          english.find((item) => item.localService && item.lang === "en-US") ||
          english.find((item) => item.localService) ||
          english.find((item) => item.lang === "en-US") ||
          english.find((item) => item.default) ||
          english[0];
        if (voice) {
          utterance.voice = voice;
          utterance.lang = voice.lang;
        }
        utterance.onstart = () => {
          if (generation.current === epoch)
            onStartedRef.current?.(term, trigger);
        };
        utterance.onend = () => finish();
        utterance.onerror = (event) => {
          if (event.error === "canceled" || event.error === "interrupted") {
            finish();
          } else {
            finish(new Error("Platform pronunciation failed"));
          }
        };
        stopActivePronunciation = stop;
        setIsPlaying(true);
        // Keep speak synchronous with an explicit click; awaiting voice discovery
        // here can lose the browser's user activation.
        synthesis.speak(utterance);
      } catch (error) {
        finish(error);
      }
    },
    [enabled, text, source, activeServerProvider, automatic],
  );

  useEffect(() => {
    setFailed(false);
    setFailureDescriptor(null);
    // Prime lazy browser voice discovery without delaying an explicit click.
    if (enabled && source === "client") window.speechSynthesis?.getVoices();
    if (autoPronounce) play("auto");
    return () => stopOwned.current();
  }, [autoPronounce, enabled, play, scopeKey, source]);

  useEffect(() => {
    const stopWhenHidden = () => {
      if (document.hidden) stopOwned.current();
    };
    const stop = () => stopOwned.current();
    document.addEventListener("visibilitychange", stopWhenHidden);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("visibilitychange", stopWhenHidden);
      window.removeEventListener("pagehide", stop);
    };
  }, []);

  return { play, isPlaying, failed, failureDescriptor };
}
