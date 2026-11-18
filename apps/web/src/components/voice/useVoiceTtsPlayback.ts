import { useEffect, useRef, useState } from "react";
import { getActionFailureFeedback } from "@lumoralingo/shared";
import { isUsageErrorCode } from "@lumoralingo/api";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { requestAuthenticatedTtsAudio } from "../../utils/ttsAudio";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";

type UseVoiceTtsPlaybackOptions = {
  onAudioPlay?: () => void;
};

const hashText = (text: string) => `${text.slice(0, 50)}_${text.length}`;

export function useVoiceTtsPlayback({
  onAudioPlay,
}: UseVoiceTtsPlaybackOptions = {}) {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0);
  const [playbackError, setPlaybackError] = useState<MessageDescriptor | null>(
    null,
  );
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Record<string, string>>({});
  const requestRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);
  const automaticDenied = useRef(false);

  useEffect(() => {
    return () => {
      generationRef.current += 1;
      requestRef.current?.abort();
      requestRef.current = null;
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      Object.values(audioCacheRef.current).forEach((url) => {
        URL.revokeObjectURL(url);
      });
      audioCacheRef.current = {};
    };
  }, []);

  const speak = async (
    text: string,
    _langHint = "en",
    trigger: "auto" | "explicit" = "explicit",
  ) => {
    if (
      !text ||
      (trigger === "auto" &&
        automaticDenied.current &&
        !audioCacheRef.current[hashText(text)])
    )
      return;

    const generation = generationRef.current + 1;
    generationRef.current = generation;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;

    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }

    setIsSpeaking(true);
    setPlaybackError(null);

    const cacheKey = hashText(text);

    try {
      let audioUrl = audioCacheRef.current[cacheKey];

      if (!audioUrl) {
        const audioBlob = await requestAuthenticatedTtsAudio(
          text,
          {},
          controller.signal,
        );
        if (generationRef.current !== generation) return;
        audioUrl = URL.createObjectURL(audioBlob);
        audioCacheRef.current[cacheKey] = audioUrl;
      }

      if (generationRef.current !== generation) return;

      const audio = new Audio(audioUrl);
      audioRef.current = audio;
      audio.playbackRate = playbackSpeed;

      audio.onended = () => {
        if (generationRef.current === generation) setIsSpeaking(false);
      };

      audio.onerror = () => {
        reportWebActionFailure(
          { code: "audio_playback_error" },
          { operation: "voice.tts.playback" },
        );
        if (generationRef.current === generation) {
          setIsSpeaking(false);
          setPlaybackError(
            describeMessage("voice:legacyPractice.playback.permission"),
          );
        }
      };

      await audio.play();
      if (generationRef.current === generation) onAudioPlay?.();
    } catch (error) {
      if (controller.signal.aborted || generationRef.current !== generation)
        return;
      if (isUsageErrorCode((error as { code?: unknown })?.code))
        automaticDenied.current = true;

      reportWebActionFailure(error, {
        operation: "voice.tts.request",
      });
      if (generationRef.current === generation) {
        setIsSpeaking(false);
        if (trigger === "explicit")
          setPlaybackError(
            getActionFailureFeedback(error, {
              messageDescriptor: describeMessage(
                "voice:legacyPractice.playback.unavailable",
              ),
            }).messageDescriptor,
          );
      }
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
    }
  };

  const clearPlaybackError = () => setPlaybackError(null);

  const toggleSpeed = () => {
    setPlaybackSpeed((prev) => {
      if (prev === 1.0) return 0.75;
      if (prev === 0.75) return 0.5;
      return 1.0;
    });
  };

  return {
    isSpeaking,
    playbackSpeed,
    playbackError,
    clearPlaybackError,
    speak,
    toggleSpeed,
  };
}
