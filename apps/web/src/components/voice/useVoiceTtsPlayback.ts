import { useEffect, useRef, useState } from "react";
import { authFetch } from "../../api/auth";

type UseVoiceTtsPlaybackOptions = {
  onAudioPlay?: () => void;
};

const hashText = (text: string) => `${text.slice(0, 50)}_${text.length}`;

export function useVoiceTtsPlayback({
  onAudioPlay,
}: UseVoiceTtsPlaybackOptions = {}) {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Record<string, string>>({});
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);

  useEffect(() => {
    const loadVoices = () => {
      voicesRef.current = window.speechSynthesis.getVoices();
      console.log("Voices loaded:", voicesRef.current.length);
    };

    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;

    return () => {
      window.speechSynthesis.onvoiceschanged = null;
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      window.speechSynthesis.cancel();
    };
  }, []);

  const fallbackSpeak = (text: string, langHint = "en") => {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);

    const voices =
      voicesRef.current.length > 0
        ? voicesRef.current
        : window.speechSynthesis.getVoices();

    if (langHint === "cn") {
      const cnVoice = voices.find((voice) => voice.lang.startsWith("zh"));
      if (cnVoice) utterance.voice = cnVoice;
    } else {
      const enVoice =
        voices.find((voice) => voice.lang.startsWith("en-US")) ||
        voices.find((voice) => voice.lang.startsWith("en"));
      if (enVoice) utterance.voice = enVoice;
    }

    utterance.rate = 0.9;
    utterance.onstart = () => setIsSpeaking(true);
    utterance.onend = () => setIsSpeaking(false);

    window.speechSynthesis.speak(utterance);
  };

  const speak = async (text: string, langHint = "en") => {
    if (!text) return;

    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }

    setIsSpeaking(true);

    const cacheKey = hashText(text);

    try {
      let audioUrl = audioCacheRef.current[cacheKey];

      if (!audioUrl) {
        const response = await authFetch(
          `/api/tts?text=${encodeURIComponent(text)}`,
        );

        if (!response.ok) {
          throw new Error("TTS request failed");
        }

        const audioBlob = await response.blob();
        audioUrl = URL.createObjectURL(audioBlob);
        audioCacheRef.current[cacheKey] = audioUrl;
      }

      const audio = new Audio(audioUrl);
      audioRef.current = audio;
      audio.playbackRate = playbackSpeed;

      audio.onended = () => {
        setIsSpeaking(false);
      };

      audio.onerror = (event) => {
        console.error("Audio playback error:", event);
        setIsSpeaking(false);
      };

      await audio.play();
      onAudioPlay?.();
    } catch (error) {
      console.error("TTS error:", error);
      setIsSpeaking(false);
      fallbackSpeak(text, langHint);
    }
  };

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
    speak,
    toggleSpeed,
  };
}
