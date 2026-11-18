import { useEffect, useRef, useState } from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";

import { authFetch } from "../../api/auth";
import { apiErrorFromResponse } from "@lumoralingo/api";
import { requestAuthenticatedTtsAudio } from "../../utils/ttsAudio";
import {
  ConversationLoopSurface,
  type ConversationLoopLog,
  type ConversationLoopLogType,
  type ConversationLoopStatus,
} from "./ConversationLoopSurface";
import {
  getVoiceLabFailureDescriptor,
  reportVoiceLabFailure,
} from "./voiceLabFailure";

interface STTResponse {
  text?: string;
}

interface LLMResponse {
  text?: string;
}

const ConversationLoop = () => {
  const [sttProvider, setSttProvider] = useState("deepgram");
  const [llmModel] = useState("");
  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [status, setStatus] = useState<ConversationLoopStatus>("idle");
  const [transcript, setTranscript] = useState("");
  const [response, setResponse] = useState("");
  const [logs, setLogs] = useState<ConversationLoopLog[]>([]);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const pipelineControllerRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);

  const releaseAudio = () => {
    const player = audioPlayerRef.current;
    if (player) {
      player.pause();
      player.onended = null;
      player.onerror = null;
      player.removeAttribute("src");
      player.load();
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
  };

  const isCurrentPipeline = (controller: AbortController, generation: number) =>
    pipelineControllerRef.current === controller &&
    generationRef.current === generation &&
    !controller.signal.aborted;

  useEffect(() => {
    return () => {
      generationRef.current += 1;
      pipelineControllerRef.current?.abort();
      pipelineControllerRef.current = null;
      const recorder = mediaRecorderRef.current;
      if (recorder) {
        recorder.onstop = null;
        if (recorder.state !== "inactive") recorder.stop();
      }
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
      releaseAudio();
    };
  }, []);

  const addLog = (
    message: MessageDescriptor,
    type: ConversationLoopLogType = "info",
  ) => {
    setLogs((current) => [...current, { time: Date.now(), message, type }]);
  };

  const startRecording = async () => {
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    pipelineControllerRef.current?.abort();
    const previousRecorder = mediaRecorderRef.current;
    if (previousRecorder) {
      previousRecorder.onstop = null;
      if (previousRecorder.state !== "inactive") previousRecorder.stop();
      previousRecorder.stream.getTracks().forEach((track) => track.stop());
    }
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
    releaseAudio();

    const controller = new AbortController();
    pipelineControllerRef.current = controller;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!isCurrentPipeline(controller, generation)) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mediaStreamRef.current = stream;
      const recorder = new MediaRecorder(stream, {
        mimeType: "audio/webm",
      });
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        if (mediaStreamRef.current === stream) mediaStreamRef.current = null;
        void processAudioLoop(controller, generation);
      };

      recorder.start();
      setIsRecording(true);
      setStatus("recording");
      setTranscript("");
      setResponse("");
      addLog(describeMessage("voice:lab.loopWeb.logs.recordingStarted"));
    } catch (error) {
      if (!isCurrentPipeline(controller, generation)) return;
      addLog(
        getVoiceLabFailureDescriptor(
          error,
          "voice_lab.conversation.microphone_start",
          describeMessage("voice:lab.failure.microphoneRecording"),
        ),
        "error",
      );
      setStatus("error");
      if (pipelineControllerRef.current === controller) {
        pipelineControllerRef.current = null;
      }
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const processAudioLoop = async (
    controller: AbortController,
    generation: number,
  ) => {
    if (!isCurrentPipeline(controller, generation)) return;
    setIsProcessing(true);
    const audioBlob = new Blob(audioChunksRef.current, { type: "audio/webm" });
    let playing = false;

    try {
      setStatus("transcribing");
      addLog(describeMessage("voice:lab.loopWeb.logs.transcribing"), "process");

      const formData = new FormData();
      formData.append("file", audioBlob);
      formData.append("provider", sttProvider);

      const sttRes = await authFetch("/api/voice-lab/stt", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      if (!isCurrentPipeline(controller, generation)) return;
      if (!sttRes.ok)
        throw await apiErrorFromResponse(sttRes, "Transcription unavailable");
      const sttData = (await sttRes.json()) as STTResponse;
      if (!isCurrentPipeline(controller, generation)) return;
      const text = sttData.text || "";

      setTranscript(text);
      addLog(
        describeMessage("voice:lab.loopWeb.logs.transcriptionReady"),
        "success",
      );

      if (!text || text.trim().length === 0) {
        addLog(describeMessage("voice:lab.loopWeb.logs.noSpeech"), "warning");
        setStatus("idle");
        setIsProcessing(false);
        if (pipelineControllerRef.current === controller) {
          pipelineControllerRef.current = null;
        }
        return;
      }

      setStatus("thinking");
      addLog(
        describeMessage("voice:lab.loopWeb.logs.preparingResponse"),
        "process",
      );

      const llmFormData = new FormData();
      llmFormData.append("text", text);
      if (llmModel) llmFormData.append("model", llmModel);

      const llmRes = await authFetch("/api/voice-lab/llm", {
        method: "POST",
        body: llmFormData,
        signal: controller.signal,
      });

      if (!isCurrentPipeline(controller, generation)) return;
      if (!llmRes.ok)
        throw await apiErrorFromResponse(llmRes, "Response unavailable");
      const llmData = (await llmRes.json()) as LLMResponse;
      if (!isCurrentPipeline(controller, generation)) return;
      const reply = llmData.text || "";

      setResponse(reply);
      addLog(
        describeMessage("voice:lab.loopWeb.logs.responseReady"),
        "success",
      );

      setStatus("synthesizing");
      addLog(
        describeMessage("voice:lab.loopWeb.logs.generatingAudio"),
        "process",
      );

      const audioBlobRes = await requestAuthenticatedTtsAudio(
        reply,
        {},
        controller.signal,
      );
      if (!isCurrentPipeline(controller, generation)) return;
      releaseAudio();
      const url = URL.createObjectURL(audioBlobRes);
      audioUrlRef.current = url;

      setStatus("playing");
      addLog(describeMessage("voice:lab.loopWeb.logs.playingResponse"));
      const player = audioPlayerRef.current;
      if (player) {
        player.src = url;
        player.onended = () => {
          if (!isCurrentPipeline(controller, generation)) return;
          releaseAudio();
          setStatus("idle");
          setIsProcessing(false);
          addLog(describeMessage("voice:lab.loopWeb.logs.complete"), "success");
          if (pipelineControllerRef.current === controller) {
            pipelineControllerRef.current = null;
          }
        };
        player.onerror = () => {
          if (!isCurrentPipeline(controller, generation)) return;
          reportVoiceLabFailure(
            { code: "audio_playback_error" },
            "voice_lab.conversation.audio_playback",
          );
          releaseAudio();
          setStatus("error");
          setIsProcessing(false);
          addLog(describeMessage("voice:lab.failure.responseAudio"), "error");
          if (pipelineControllerRef.current === controller) {
            pipelineControllerRef.current = null;
          }
        };
        await player.play();
        if (!isCurrentPipeline(controller, generation)) return;
        playing = true;
      } else {
        throw new Error("Audio player is unavailable");
      }
    } catch (error) {
      if (!isCurrentPipeline(controller, generation)) return;
      releaseAudio();
      addLog(
        getVoiceLabFailureDescriptor(
          error,
          "voice_lab.conversation.run",
          describeMessage("voice:lab.failure.conversationRun"),
        ),
        "error",
      );
      setStatus("error");
      setIsProcessing(false);
    } finally {
      if (!playing && pipelineControllerRef.current === controller) {
        pipelineControllerRef.current = null;
      }
    }
  };

  return (
    <ConversationLoopSurface
      actions={{
        changeSttProvider: setSttProvider,
        toggleRecording: () =>
          void (isRecording ? stopRecording() : startRecording()),
      }}
      audioPlayerRef={audioPlayerRef}
      state={{
        isProcessing,
        isRecording,
        logs,
        response,
        status,
        sttProvider,
        transcript,
      }}
    />
  );
};

export default ConversationLoop;
