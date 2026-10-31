import { useCallback, useEffect, useId, useRef, useState } from "react";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useUsageCapabilities } from "@lumoralingo/shared";
import { isUsageErrorCode } from "@lumoralingo/api";

import { requestAuthenticatedTtsAudio } from "../../utils/ttsAudio";
import { useToast } from "../ui";
import { TTSPanelSurface, type TTSPanelSurfaceState } from "./TTSPanelSurface";
import { getVoiceLabFailureDescriptor } from "./voiceLabFailure";

const TTSPanel = () => {
  const usage = useUsageCapabilities();
  const usageRef = useRef(usage);
  useEffect(() => {
    usageRef.current = usage;
  }, [usage]);
  const [text, setText] = useState(
    "Hello, this is a test of the neural voice synthesis system.",
  );
  const [loading, setLoading] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [downloadName, setDownloadName] = useState("speech");
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);
  const autoplayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { addToast } = useToast();
  const { formatMessage, t } = useI18n();
  const textId = useId();

  const releaseAudio = useCallback(() => {
    if (autoplayTimerRef.current) {
      clearTimeout(autoplayTimerRef.current);
      autoplayTimerRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute("src");
      audioRef.current.load();
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      generationRef.current += 1;
      requestRef.current?.abort();
      releaseAudio();
    };
  }, [releaseAudio]);

  const handleGenerate = useCallback(async () => {
    if (!text.trim() || !usageRef.current.canGenerate("paid_speech")) return;

    const generation = generationRef.current + 1;
    generationRef.current = generation;
    requestRef.current?.abort();
    releaseAudio();
    setAudioUrl(null);
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);

    try {
      const blob = await requestAuthenticatedTtsAudio(
        text,
        {},
        controller.signal,
      );
      if (generationRef.current !== generation || controller.signal.aborted) {
        return;
      }
      const url = URL.createObjectURL(blob);
      audioUrlRef.current = url;
      setAudioUrl(url);
      setDownloadName(`speech-${Date.now()}`);

      autoplayTimerRef.current = setTimeout(() => {
        if (generationRef.current === generation && audioRef.current) {
          void audioRef.current.play().catch((error) => {
            addToast(
              formatMessage(
                getVoiceLabFailureDescriptor(
                  error,
                  "voice_lab.tts.autoplay",
                  describeMessage("voice:lab.failure.autoplayBlocked"),
                ),
              ),
              "warning",
            );
          });
        }
        autoplayTimerRef.current = null;
      }, 100);
    } catch (error) {
      if (controller.signal.aborted) return;
      usageRef.current.reportFailure("paid_speech", error);
      const message = getVoiceLabFailureDescriptor(
        error,
        "voice_lab.tts.generate",
        describeMessage("voice:lab.failure.audioGenerate"),
      );
      addToast(
        formatMessage(message),
        "error",
        undefined,
        isUsageErrorCode((error as { code?: unknown })?.code)
          ? undefined
          : {
              label: t("voice:lab.common.tryAgain"),
              onClick: () => void handleGenerate(),
            },
      );
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
      if (generationRef.current === generation) setLoading(false);
    }
  }, [addToast, formatMessage, releaseAudio, t, text]);

  const surfaceState: TTSPanelSurfaceState = loading
    ? { phase: "generating" }
    : audioUrl
      ? { phase: "ready", audioUrl }
      : { phase: "idle" };

  return (
    <TTSPanelSurface
      actions={{
        changeText: setText,
        generate: () => void handleGenerate(),
        replay: () => {
          void audioRef.current?.play().catch((error) => {
            addToast(
              formatMessage(
                getVoiceLabFailureDescriptor(
                  error,
                  "voice_lab.tts.replay",
                  describeMessage("voice:lab.failure.audioPlay"),
                ),
              ),
              "error",
            );
          });
        },
      }}
      generationDisabled={!usage.canGenerate("paid_speech")}
      audioRef={audioRef}
      downloadName={downloadName}
      state={surfaceState}
      text={text}
      textId={textId}
    />
  );
};

export default TTSPanel;
