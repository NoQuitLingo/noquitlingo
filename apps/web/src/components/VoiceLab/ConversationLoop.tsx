import { useEffect, useState, useRef } from "react";
import type { ComponentType } from "react";
import {
  Mic,
  Volume2,
  Square,
  Loader2,
  Bot,
  ArrowRight,
  MessageSquare,
  RefreshCw,
} from "lucide-react";
import { Card, Button } from "../ui";
import { authFetch } from "../../api/auth";
import { requestAuthenticatedTtsAudio } from "../../utils/ttsAudio";

type LogType = "info" | "success" | "process" | "warning" | "error";
type LoopStatus =
  | "idle"
  | "recording"
  | "transcribing"
  | "thinking"
  | "synthesizing"
  | "playing"
  | "error";

interface LoopLog {
  time: string;
  message: string;
  type: LogType;
}

interface STTResponse {
  text?: string;
}

interface LLMResponse {
  text?: string;
}

interface FlowStepProps {
  icon: ComponentType<{ size?: number }>;
  label: string;
  active: boolean;
}

interface ArrowProps {
  active: boolean;
}

const ConversationLoop = () => {
  // Configuration State
  const [sttProvider, setSttProvider] = useState("deepgram");
  const [llmModel] = useState(""); // Default from backend

  // Loop State
  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [status, setStatus] = useState<LoopStatus>("idle");

  // Data State
  const [transcript, setTranscript] = useState("");
  const [response, setResponse] = useState("");
  const [logs, setLogs] = useState<LoopLog[]>([]);

  // Refs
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

  const isCurrentPipeline = (
    controller: AbortController,
    generation: number,
  ) =>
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

  const addLog = (message: string, type: LogType = "info") => {
    setLogs((prev) => [
      ...prev,
      { time: new Date().toLocaleTimeString(), message, type },
    ]);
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
      addLog("Started recording...", "info");
    } catch (err) {
      if (!isCurrentPipeline(controller, generation)) return;
      console.error("Mic Error:", err);
      addLog(
        `Microphone Error: ${err instanceof Error ? err.message : "Unknown error"}`,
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
      // Processing triggers in onstop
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
      // 1. STT
      setStatus("transcribing");
      addLog(`Transcribing audio via ${sttProvider}...`, "process");

      const formData = new FormData();
      formData.append("file", audioBlob);
      formData.append("provider", sttProvider);

      const sttRes = await authFetch("/api/voice-lab/stt", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      if (!isCurrentPipeline(controller, generation)) return;
      if (!sttRes.ok) throw new Error("STT Failed");
      const sttData = (await sttRes.json()) as STTResponse;
      if (!isCurrentPipeline(controller, generation)) return;
      const text = sttData.text || "";

      setTranscript(text);
      addLog(`Transcript: "${text}"`, "success");

      if (!text || text.trim().length === 0) {
        addLog("No speech detected.", "warning");
        setStatus("idle");
        setIsProcessing(false);
        if (pipelineControllerRef.current === controller) {
          pipelineControllerRef.current = null;
        }
        return;
      }

      // 2. LLM
      setStatus("thinking");
      addLog("Sending to LLM...", "process");

      const llmFormData = new FormData();
      llmFormData.append("text", text);
      if (llmModel) llmFormData.append("model", llmModel);

      const llmRes = await authFetch("/api/voice-lab/llm", {
        method: "POST",
        body: llmFormData,
        signal: controller.signal,
      });

      if (!isCurrentPipeline(controller, generation)) return;
      if (!llmRes.ok) throw new Error("LLM Failed");
      const llmData = (await llmRes.json()) as LLMResponse;
      if (!isCurrentPipeline(controller, generation)) return;
      const reply = llmData.text || "";

      setResponse(reply);
      addLog(`AI Response: "${reply}"`, "success");

      // 3. TTS
      setStatus("synthesizing");
      addLog(
        "Synthesizing audio via the configured product provider...",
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

      // 4. Play
      setStatus("playing");
      addLog("Playing response...", "info");
      const player = audioPlayerRef.current;
      if (player) {
        player.src = url;
        player.onended = () => {
          if (!isCurrentPipeline(controller, generation)) return;
          releaseAudio();
          setStatus("idle");
          setIsProcessing(false);
          addLog("Loop complete.", "success");
          if (pipelineControllerRef.current === controller) {
            pipelineControllerRef.current = null;
          }
        };
        player.onerror = () => {
          if (!isCurrentPipeline(controller, generation)) return;
          releaseAudio();
          setStatus("error");
          setIsProcessing(false);
          addLog("Audio playback failed.", "error");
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
    } catch (err) {
      if (!isCurrentPipeline(controller, generation)) return;
      releaseAudio();
      console.error("Loop Error:", err);
      addLog(
        `Error: ${err instanceof Error ? err.message : "Unknown error"}`,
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
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-in fade-in zoom-in-95 duration-500">
      {/* Control Panel */}
      <div className="lg:col-span-1 space-y-6">
        <Card className="p-6 bg-surface-raised border-l-4 border-l-action-primary-bg">
          <h2 className="text-xl font-serif font-bold text-text-primary mb-6 flex items-center gap-2">
            <RefreshCw className="text-action-primary-bg animate-spin-slow" />
            Loop Control
          </h2>

          {/* Config */}
          <div className="space-y-4 mb-8">
            <div>
              <label className="block text-xs font-mono text-text-muted mb-1">
                STT Provider (Incubator)
              </label>
              <select
                value={sttProvider}
                onChange={(e) => setSttProvider(e.target.value)}
                className="w-full bg-surface-canvas border border-border rounded p-2 text-sm font-mono text-text-primary focus:border-action-primary-bg outline-none"
              >
                <option value="deepgram">Deepgram (Nova-2)</option>
                <option value="google">Google (Gemini)</option>
              </select>
            </div>

            <p className="text-xs font-mono text-text-muted">
              TTS uses the backend-configured Speech Synthesis provider.
            </p>
          </div>

          {/* Action Button */}
          <div className="flex justify-center">
            <Button
              onClick={isRecording ? stopRecording : startRecording}
              disabled={isProcessing && !isRecording}
              className={`w-full h-16 text-lg font-bold tracking-widest relative overflow-hidden transition-all duration-300 ${
                isRecording
                  ? "bg-status-error-fg hover:bg-status-error-fg/90 text-text-primary shadow-[0_0_20px_rgba(var(--color-status-error-fg-rgb),0.4)]"
                  : "bg-action-primary-bg hover:bg-action-primary-bg/90 text-text-inverse shadow-[0_0_20px_rgba(var(--color-action-primary-bg-rgb),0.4)]"
              }`}
            >
              <div className="flex items-center gap-3 z-10">
                {isRecording ? <Square fill="currentColor" /> : <Mic />}
                {isRecording ? "STOP RECORDING" : "START LOOP"}
              </div>

              {/* Pulse Effect */}
              {isRecording && (
                <span className="absolute inset-0 bg-surface-raised/20 animate-pulse rounded-md"></span>
              )}
            </Button>
          </div>

          {/* Status Indicator */}
          <div className="mt-6 flex items-center justify-center gap-2 font-mono text-sm">
            <div
              className={`w-3 h-3 rounded-full ${
                status === "idle"
                  ? "bg-category-audiobook-bg"
                  : status === "recording"
                    ? "bg-status-error-fg animate-pulse"
                    : status === "error"
                      ? "bg-status-error-fg"
                      : "bg-action-primary-bg animate-bounce"
              }`}
            />
            <span className="uppercase text-text-muted">{status}</span>
          </div>
        </Card>

        {/* Audio Player (Hidden visually but functional) */}
        <audio ref={audioPlayerRef} className="hidden" controls />
      </div>

      {/* Visualize / Chat */}
      <div className="lg:col-span-2 space-y-6">
        {/* Flow Visualizer */}
        <div className="flex items-center justify-between px-4 py-8 border border-border rounded-lg bg-surface-raised/50 relative overflow-hidden">
          {/* Background Grid */}
          <div className="absolute inset-0 opacity-5 bg-[linear-gradient(to_right,rgba(var(--color-border-default-rgb),0.12)_1px,transparent_1px),linear-gradient(to_bottom,rgba(var(--color-border-default-rgb),0.12)_1px,transparent_1px)] bg-[size:24px_24px]"></div>

          <FlowStep icon={Mic} label="Input" active={status === "recording"} />
          <Arrow active={status === "transcribing"} />
          <FlowStep
            icon={Bot}
            label="LLM Processing"
            active={status === "thinking"}
          />
          <Arrow active={status === "synthesizing"} />
          <FlowStep
            icon={Volume2}
            label="Output"
            active={status === "playing"}
          />
        </div>

        {/* Log / Transcript */}
        <Card className="flex-1 min-h-[400px] flex flex-col bg-surface-canvas border border-border font-mono text-sm p-4">
          <div className="flex-1 space-y-4 overflow-y-auto max-h-[500px] pr-2 custom-scrollbar">
            {logs.length === 0 && (
              <div className="h-full flex flex-col items-center justify-center text-text-muted opacity-30">
                <MessageSquare size={48} className="mb-4" />
                <p>Ready to start conversation loop...</p>
              </div>
            )}

            {logs.map((log, i) => (
              <div
                key={i}
                className={`flex gap-3 fade-in ${
                  log.type === "error"
                    ? "text-status-error-fg"
                    : log.type === "success"
                      ? "text-action-primary-bg"
                      : log.type === "process"
                        ? "text-status-info-fg"
                        : log.type === "warning"
                          ? "text-status-warning-fg"
                          : "text-text-muted"
                }`}
              >
                <span className="opacity-50 text-xs mt-0.5 select-none">
                  {log.time}
                </span>
                <span>
                  {log.type === "process" && (
                    <Loader2 size={12} className="inline mr-2 animate-spin" />
                  )}
                  {log.message}
                </span>
              </div>
            ))}
          </div>

          {/* Result Card Preview */}
          {(transcript || response) && (
            <div className="mt-4 pt-4 border-t border-border space-y-4">
              {transcript && (
                <div className="bg-surface-raised p-3 rounded border-l-2 border-status-info-fg">
                  <div className="text-xs text-status-info-fg mb-1 font-bold">
                    YOU
                  </div>
                  <p className="text-text-primary">{transcript}</p>
                </div>
              )}
              {response && (
                <div className="bg-surface-raised p-3 rounded border-l-2 border-action-primary-bg">
                  <div className="text-xs text-action-primary-bg mb-1 font-bold">
                    AI
                  </div>
                  <p className="text-text-primary">{response}</p>
                </div>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
};

const FlowStep = ({ icon: Icon, label, active }: FlowStepProps) => (
  <div
    className={`flex flex-col items-center gap-2 z-10 transition-all duration-500 ${active ? "scale-110" : "opacity-40"}`}
  >
    <div
      className={`p-4 rounded-full border-2 ${active ? "border-action-primary-bg bg-action-primary-bg/10 text-action-primary-bg shadow-[0_0_15px_rgb(var(--color-action-primary-bg-rgb)/0.3)]" : "border-text-muted text-text-muted"}`}
    >
      <Icon size={24} />
    </div>
    <span
      className={`text-xs font-bold uppercase tracking-wider ${active ? "text-action-primary-bg" : "text-text-muted"}`}
    >
      {label}
    </span>
  </div>
);

const Arrow = ({ active }: ArrowProps) => (
  <div
    className={`flex-1 h-0.5 mx-4 relative ${active ? "bg-action-primary-bg/50" : "bg-border"}`}
  >
    {active && (
      <div className="absolute inset-0 bg-action-primary-bg animate-progress-bar"></div>
    )}
    <ArrowRight
      className={`absolute -right-2 -top-2.5 ${active ? "text-action-primary-bg" : "text-border"}`}
      size={16}
    />
  </div>
);

export default ConversationLoop;
