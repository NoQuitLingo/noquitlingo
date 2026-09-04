import React, { useState, useEffect, useRef } from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
  type MessageKey,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { Card, Button, Tag } from "../ui";
import { Mic, MicOff, AlertCircle, Zap, Activity } from "lucide-react";
import { getAccessToken } from "../../api/auth";
import { resolveAuthedWsUrl } from "../../utils/backendEndpoint";
import { getVoiceLabFailureDescriptor } from "./voiceLabFailure";

type ConnectionState = "disconnected" | "connecting" | "connected" | "error";
type ModelType = "nova-3" | "flux";

type EventType = "info" | "success" | "error";

const CONNECTION_LABELS: Record<ConnectionState, MessageKey> = {
  disconnected: "voice:practice.statuses.disconnected",
  connecting: "voice:lab.states.connecting",
  connected: "voice:lab.states.connected",
  error: "voice:lab.states.error",
};

const EVENT_TYPE_LABELS: Record<EventType, MessageKey> = {
  info: "voice:lab.eventTypes.info",
  success: "voice:lab.eventTypes.success",
  error: "voice:lab.eventTypes.error",
};

interface EventItem {
  timestamp: number;
  type: EventType;
  message: MessageDescriptor;
}

interface ProxyMessage {
  type?: string;
  model?: string;
  text?: string;
  is_final?: boolean;
  message?: string;
}

interface PCMController {
  type: "pcm";
  stream: MediaStream;
  audioContext: AudioContext;
  processor: ScriptProcessorNode;
  source: MediaStreamAudioSourceNode;
}

interface MediaRecorderController {
  type: "mediarecorder";
  stream: MediaStream;
  recorder: MediaRecorder;
}

type MicrophoneController = PCMController | MediaRecorderController;

const DeepgramUnified = () => {
  const { formatMessage, formatter, t } = useI18n();
  // Connection State
  const [isListening, setIsListening] = useState(false);
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("disconnected");
  const [error, setError] = useState<MessageDescriptor | null>(null);

  // Model Configuration
  const [model, setModel] = useState<ModelType>("nova-3"); // 'nova-3' or 'flux'

  // Transcription Results
  const [transcript, setTranscript] = useState("");
  const [interimTranscript, setInterimTranscript] = useState("");
  const [eventLog, setEventLog] = useState<EventItem[]>([]);

  // Advanced Info

  // Refs
  const microphoneRef = useRef<MicrophoneController | null>(null);
  const connectionRef = useRef<WebSocket | null>(null);
  const eventLogRef = useRef<HTMLDivElement | null>(null);

  const addEvent = (type: EventType, message: MessageDescriptor) => {
    setEventLog((prev) =>
      [...prev, { timestamp: Date.now(), type, message }].slice(-50),
    );
  };

  const startDeepgram = async () => {
    try {
      setConnectionState("connecting");
      setError(null);
      setEventLog([]);
      setTranscript("");
      setInterimTranscript("");

      // 1. Setup Microphone
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      // 2. Connect to Backend Proxy
      const token = await getAccessToken();
      const wsUrl = resolveAuthedWsUrl(
        `/api/voice-lab/deepgram/live-stt?model=${model}`,
        token,
      );

      addEvent("info", describeMessage("voice:lab.events.connectingSecurely"));
      const ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        setConnectionState("connected");
        addEvent(
          "success",
          describeMessage("voice:lab.events.connectionOpened"),
        );

        // Start sending audio
        startMicrophone(stream, ws);
      };

      ws.onclose = () => {
        setConnectionState("disconnected");
        addEvent("info", describeMessage("voice:lab.events.connectionClosed"));
        stopMicrophone();
      };

      ws.onerror = (errorEvent) => {
        const message = getVoiceLabFailureDescriptor(
          errorEvent,
          "voice_lab.transcription.connection",
          describeMessage("voice:lab.failure.liveTranscriptionConnect"),
        );
        setError(message);
        setConnectionState("error");
        setIsListening(false);
        stopMicrophone();
        addEvent(
          "error",
          describeMessage("voice:lab.events.connectionInterrupted"),
        );
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as ProxyMessage;

          if (msg.type === "ready") {
            addEvent("success", describeMessage("voice:lab.events.ready"));
          } else if (msg.type === "transcript") {
            const text = msg.text || "";
            if (msg.is_final) {
              setTranscript((prev) => prev + (prev ? " " : "") + text);
              setInterimTranscript("");
            } else {
              setInterimTranscript(text);
            }
          } else if (msg.type === "error") {
            const message = getVoiceLabFailureDescriptor(
              msg,
              "voice_lab.transcription.stream",
              describeMessage("voice:lab.failure.liveTranscriptionInterrupted"),
            );
            setError(message);
            addEvent(
              "error",
              describeMessage("voice:lab.events.transcriptionInterrupted"),
            );
          }
        } catch {
          // ignore
        }
      };

      connectionRef.current = ws;
      setIsListening(true);
    } catch (error) {
      const message = getVoiceLabFailureDescriptor(
        error,
        "voice_lab.transcription.start",
        describeMessage("voice:lab.failure.liveTranscriptionStart"),
      );
      setError(message);
      setConnectionState("error");
      addEvent(
        "error",
        describeMessage("voice:lab.events.transcriptionDidNotStart"),
      );
      stopMicrophone();
    }
  };

  const startMicrophone = (stream: MediaStream, ws: WebSocket) => {
    if (model === "flux") {
      // Flux requires raw PCM audio (linear16)
      // Use Web Audio API to capture raw samples
      startPCMAudio(stream, ws);
    } else {
      // Nova can handle WebM containers
      startMediaRecorder(stream, ws);
    }
  };

  const startPCMAudio = (stream: MediaStream, ws: WebSocket) => {
    addEvent("info", describeMessage("voice:lab.events.preparingMicrophone"));

    const AudioContextCtor =
      window.AudioContext ||
      ((window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext as typeof AudioContext);
    const audioContext = new AudioContextCtor({
      sampleRate: 16000, // Flux recommended sample rate
    });

    const source = audioContext.createMediaStreamSource(stream);

    // Use ScriptProcessorNode for PCM capture (deprecated but widely supported)
    // Buffer size: 4096 samples at 16kHz = 256ms chunks
    const processor = audioContext.createScriptProcessor(4096, 1, 1);

    processor.onaudioprocess = (e) => {
      if (ws.readyState === WebSocket.OPEN) {
        const inputData = e.inputBuffer.getChannelData(0);
        // Convert float32 to int16 PCM
        const pcmData = floatTo16BitPCM(inputData);
        ws.send(pcmData);
      }
    };

    source.connect(processor);
    processor.connect(audioContext.destination);

    // Store refs for cleanup
    microphoneRef.current = {
      type: "pcm",
      stream,
      audioContext,
      processor,
      source,
    };

    addEvent("success", describeMessage("voice:lab.events.microphoneStarted"));
  };

  const floatTo16BitPCM = (float32Array: Float32Array) => {
    const buffer = new ArrayBuffer(float32Array.length * 2);
    const view = new DataView(buffer);
    for (let i = 0; i < float32Array.length; i++) {
      let s = Math.max(-1, Math.min(1, float32Array[i]));
      view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return buffer;
  };

  const startMediaRecorder = (stream: MediaStream, ws: WebSocket) => {
    const mimeType = "audio/webm;codecs=opus";
    addEvent("info", describeMessage("voice:lab.events.preparingMicrophone"));

    const mediaRecorder = new MediaRecorder(stream, { mimeType });
    microphoneRef.current = {
      type: "mediarecorder",
      stream,
      recorder: mediaRecorder,
    };

    mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0 && ws.readyState === WebSocket.OPEN) {
        ws.send(event.data);
      }
    };

    mediaRecorder.start(250); // 250ms chunks
    addEvent("success", describeMessage("voice:lab.events.microphoneStarted"));
  };

  const stopDeepgram = () => {
    const conn = connectionRef.current;
    if (conn) {
      conn.close();
      connectionRef.current = null;
    }
    stopMicrophone();
    setConnectionState("disconnected");
    setIsListening(false);
    addEvent("info", describeMessage("voice:lab.events.stoppedTranscription"));
  };

  const stopMicrophone = () => {
    const mic = microphoneRef.current;
    if (mic) {
      if (mic.type === "pcm") {
        // Cleanup PCM audio
        mic.processor.disconnect();
        mic.source.disconnect();
        void mic.audioContext.close();
        mic.stream.getTracks().forEach((track) => track.stop());
      } else if (mic.type === "mediarecorder") {
        // Cleanup MediaRecorder
        if (mic.recorder.state !== "inactive") {
          mic.recorder.stop();
        }
        mic.stream.getTracks().forEach((track) => track.stop());
      }
      microphoneRef.current = null;
    }
  };

  // Auto-scroll event log
  useEffect(() => {
    if (eventLogRef.current) {
      eventLogRef.current.scrollTop = eventLogRef.current.scrollHeight;
    }
  }, [eventLog]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopDeepgram();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const getEventColor = (type: string) => {
    switch (type) {
      case "success":
        return "text-action-primary-bg";
      case "error":
        return "text-status-error-fg";
      case "transcript":
        return "text-text-primary";
      default:
        return "text-text-muted";
    }
  };

  return (
    <div className="space-y-6">
      <Card title={t("voice:lab.transcriptionTools.deepgramLive")}>
        <div className="space-y-6">
          {/* Model Selection */}
          <div className="space-y-2">
            <label className="text-xs font-mono font-bold text-text-muted uppercase flex items-center gap-2">
              <Zap size={14} />
              {t("voice:lab.transcriptionTools.mode")}
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={model === "nova-3"}
                onClick={() => setModel("nova-3")}
                disabled={isListening}
                className={`p-4 border-2 rounded-lg font-mono text-sm transition-all ${
                  model === "nova-3"
                    ? "border-action-primary-bg bg-action-primary-bg/10 text-action-primary-bg"
                    : "border-border text-text-muted hover:border-text-secondary"
                } ${isListening ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
              >
                <div className="font-bold">
                  {t("voice:lab.transcriptionTools.nova3Name")}
                </div>
                <div className="text-xs mt-1 opacity-70">
                  {t("voice:lab.transcriptionTools.generalSpeech")}
                </div>
              </button>
              <button
                type="button"
                aria-pressed={model === "flux"}
                onClick={() => setModel("flux")}
                disabled={isListening}
                className={`p-4 border-2 rounded-lg font-mono text-sm transition-all ${
                  model === "flux"
                    ? "border-status-info-fg bg-status-info-fg/10 text-status-info-fg"
                    : "border-border text-text-muted hover:border-text-secondary"
                } ${isListening ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
              >
                <div className="font-bold">
                  {t("voice:lab.transcriptionTools.fluxName")}
                </div>
                <div className="text-xs mt-1 opacity-70">
                  {t("voice:lab.transcriptionTools.conversation")}
                </div>
              </button>
            </div>
          </div>

          {/* Connection State & Controls */}
          <div className="p-4 bg-surface-raised rounded border border-border">
            <div className="flex items-center justify-between mb-4">
              <span className="text-xs font-mono text-text-muted uppercase font-bold">
                {t("voice:lab.common.status")}
              </span>
              <Tag
                color={
                  connectionState === "connected"
                    ? "green"
                    : connectionState === "connecting"
                      ? "amber"
                      : connectionState === "error"
                        ? "pink"
                        : "gray"
                }
              >
                {t(CONNECTION_LABELS[connectionState])}
              </Tag>
            </div>

            {error && (
              <div
                role="alert"
                className="mb-4 p-2 bg-status-error-fg/10 border border-status-error-fg/50 text-status-error-fg text-xs rounded flex items-start gap-2"
              >
                <AlertCircle size={14} className="mt-0.5 shrink-0" />
                <span>{formatMessage(error)}</span>
              </div>
            )}

            <Button
              fullWidth
              variant={isListening ? "danger" : "primary"}
              onClick={isListening ? stopDeepgram : startDeepgram}
              isLoading={connectionState === "connecting"}
            >
              {isListening ? (
                <>
                  {" "}
                  <MicOff size={16} className="me-2" />
                  {t("voice:lab.common.stopTranscription")}
                </>
              ) : (
                <>
                  {" "}
                  <Mic size={16} className="me-2" />
                  {t("voice:lab.common.startTranscription")}
                </>
              )}
            </Button>
          </div>
        </div>
      </Card>

      {/* Results Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Live Transcript */}
        <Card
          title={t("voice:lab.common.liveTranscript")}
          className="flex flex-col"
        >
          <div className="flex-grow space-y-4">
            <div className="min-h-[200px] max-h-[300px] overflow-y-auto bg-surface-raised p-4 rounded border border-border">
              {transcript ? (
                <div className="font-serif text-lg leading-relaxed whitespace-pre-wrap">
                  {transcript}
                </div>
              ) : (
                <div className="flex items-center justify-center h-full text-text-muted/30 font-mono text-sm">
                  {t(
                    isListening
                      ? "voice:lab.common.listening"
                      : "voice:lab.common.readyToTranscribe",
                  )}
                </div>
              )}
            </div>

            {interimTranscript && (
              <div className="p-3 bg-status-info-fg/5 border border-status-info-fg/30 rounded">
                <div className="text-xs font-mono text-status-info-fg mb-1 flex items-center gap-2">
                  <Activity size={12} className="animate-pulse" />
                  {t("voice:lab.common.inProgress")}
                </div>
                <div className="font-serif text-base text-status-info-fg/80 italic">
                  {interimTranscript}
                </div>
              </div>
            )}

            {transcript && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setTranscript("");
                  setInterimTranscript("");
                  // setLastResult(null);
                }}
              >
                {t("voice:lab.common.clearTranscription")}
              </Button>
            )}
          </div>
        </Card>

        {/* Event Log */}
        <Card title={t("voice:lab.common.eventLog")} className="flex flex-col">
          <div
            ref={eventLogRef}
            className="flex-grow h-[400px] overflow-y-auto bg-surface-raised p-4 rounded border border-border font-mono text-xs space-y-1"
          >
            {eventLog.length === 0 ? (
              <div className="flex items-center justify-center h-full text-text-muted/30">
                {t("voice:lab.connectivity.noEvents")}
              </div>
            ) : (
              eventLog.map((event, idx) => (
                <div key={idx} className="border-b border-border/30 pb-1 mb-1">
                  <div className="flex items-start gap-2">
                    <span className="text-text-muted shrink-0">
                      {formatter.formatInstant(event.timestamp, {
                        timeStyle: "medium",
                      })}
                    </span>
                    <span className={`font-bold ${getEventColor(event.type)}`}>
                      [{t(EVENT_TYPE_LABELS[event.type])}]
                    </span>
                  </div>
                  <div className="ms-2 mt-1 text-text-primary">
                    {formatMessage(event.message)}
                  </div>
                </div>
              ))
            )}
          </div>
          {eventLog.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setEventLog([])}
              className="mt-2"
            >
              {t("voice:lab.common.clearLog")}
            </Button>
          )}
        </Card>
      </div>
    </div>
  );
};

export default DeepgramUnified;
