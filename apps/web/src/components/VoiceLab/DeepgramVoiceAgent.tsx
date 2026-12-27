import React, { useState, useEffect, useRef } from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { Card, Button, Tag, Select } from "../ui";
import {
  Mic,
  MicOff,
  Bot,
  User,
  Volume2,
  Loader2,
  Radio,
  Wrench,
} from "lucide-react";
import { resolveWsUrl } from "../../utils/backendEndpoint";
import {
  getVoiceLabFailureDescriptor,
  reportVoiceLabFailure,
} from "./voiceLabFailure";

type ConnectionState = "disconnected" | "connecting" | "connected" | "error";
type AgentState = "idle" | "listening" | "thinking" | "speaking";

interface AgentConfig {
  voice: string;
  llm_provider: string;
  system_prompt: string;
  greeting: string;
  functions_enabled: boolean;
}

type ChatMessage =
  | { role: "user" | "ai"; text: string; timestamp: string }
  | {
      role: "function";
      type: "call" | "result";
      timestamp: string;
    };

interface AgentMessage {
  type?: string;
  role?: "user" | "assistant" | string;
  content?: string;
  voice?: string;
  llm_provider?: string;
  session_id?: string;
  name?: string;
  parameters?: unknown;
  result?: Record<string, unknown>;
  message?: string;
}

interface MicController {
  stream: MediaStream;
  audioContext: AudioContext;
  processor: ScriptProcessorNode;
  source: MediaStreamAudioSourceNode;
}

/**
 * Deepgram Voice Agent - Unified API Version
 *
 * Uses Deepgram's Voice Agent API (wss://agent.deepgram.com/v1/agent/converse)
 * for lowest latency STT → LLM → TTS pipeline.
 *
 * Key features:
 * - Single WebSocket connection
 * - Built-in VAD and barge-in
 * - ~300ms response latency
 */
const DeepgramVoiceAgent = () => {
  const { formatMessage, t } = useI18n();
  const [isActive, setIsActive] = useState(false);
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("disconnected");
  const [agentState, setAgentState] = useState<AgentState>("idle"); // idle, listening, thinking, speaking
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pendingTranscript, setPendingTranscript] = useState("");
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [config, setConfig] = useState<AgentConfig>({
    voice: "aura-2-asteria-en",
    llm_provider: "default", // Default: uses Deepgram's built-in gpt-4o-mini
    system_prompt:
      "You are a helpful and concise AI English learning assistant. You can look up words in the dictionary and provide example sentences. Keep responses brief and educational.",
    greeting:
      "Hello! I can help you learn English. Ask me to define words or give examples!",
    functions_enabled: true, // Enable function calling by default
  });

  const wsRef = useRef<WebSocket | null>(null);
  const microphoneRef = useRef<MicController | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef(0);
  const chatContainerRef = useRef<HTMLDivElement | null>(null);
  const pendingAssistantTextRef = useRef(""); // Track assistant turn
  const pendingUserTextRef = useRef(""); // Track user turn

  // Audio settings - must match backend (16kHz linear16)
  const SAMPLE_RATE = 16000;

  // Play 16kHz PCM audio
  const playAudioChunk = (data: ArrayBuffer) => {
    if (
      !audioContextRef.current ||
      audioContextRef.current.state === "closed"
    ) {
      const AudioContextCtor =
        window.AudioContext ||
        ((window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext as typeof AudioContext);
      audioContextRef.current = new AudioContextCtor({
        sampleRate: SAMPLE_RATE,
      });
    }

    if (audioContextRef.current.state === "suspended") {
      void audioContextRef.current.resume().catch((error) => {
        reportVoiceLabFailure(error, "voice_lab.agent.audio_resume");
      });
    }

    const ctx = audioContextRef.current;

    // Convert Int16 PCM to Float32
    const rawData = new Int16Array(data);
    const float32Data = new Float32Array(rawData.length);
    for (let i = 0; i < rawData.length; i++) {
      float32Data[i] = rawData[i] / 0x8000;
    }

    const buffer = ctx.createBuffer(1, float32Data.length, SAMPLE_RATE);
    buffer.getChannelData(0).set(float32Data);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const startTime = Math.max(ctx.currentTime, nextStartTimeRef.current);
    source.start(startTime);
    nextStartTimeRef.current = startTime + buffer.duration;
  };

  // Stop audio playback immediately (for barge-in)
  const stopAudioPlayback = () => {
    if (audioContextRef.current && audioContextRef.current.state !== "closed") {
      void audioContextRef.current.close().catch((error) => {
        reportVoiceLabFailure(error, "voice_lab.agent.audio_close");
      });
      audioContextRef.current = null;
    }
    nextStartTimeRef.current = 0;
  };

  const startAgent = async () => {
    try {
      setConnectionState("connecting");
      setError(null);
      setMessages([]);

      // 1. Request microphone access
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      // 2. Connect to unified WebSocket endpoint
      const params = new URLSearchParams({
        voice: config.voice,
        llm_provider: config.llm_provider,
        system_prompt: config.system_prompt,
        greeting: config.greeting,
        functions_enabled: String(config.functions_enabled),
      }).toString();
      const wsUrl = resolveWsUrl(
        `/api/voice-lab/deepgram/unified-voice-agent?${params}`,
      );

      const ws = new WebSocket(wsUrl);
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      ws.onopen = () => {
        setConnectionState("connected");
        startMicrophone(stream, ws);
        setIsActive(true);
      };

      ws.onmessage = (event) => {
        try {
          if (typeof event.data === "string") {
            const msg = JSON.parse(event.data) as AgentMessage;
            handleAgentMessage(msg);
          } else if (event.data instanceof ArrayBuffer) {
            playAudioChunk(event.data);
          }
        } catch (error) {
          reportVoiceLabFailure(error, "voice_lab.agent.message_process");
          setError(
            describeMessage("voice:lab.failure.conversationInterrupted"),
          );
        }
      };

      ws.onerror = (errorEvent) => {
        setError(
          getVoiceLabFailureDescriptor(
            errorEvent,
            "voice_lab.agent.connection",
            describeMessage("voice:lab.failure.conversationConnect"),
          ),
        );
        setConnectionState("error");
      };

      ws.onclose = () => {
        stopAgent();
      };
    } catch (error) {
      setError(
        getVoiceLabFailureDescriptor(
          error,
          "voice_lab.agent.start",
          describeMessage("voice:lab.failure.conversationStart"),
        ),
      );
      setConnectionState("error");
    }
  };

  const handleAgentMessage = (msg: AgentMessage) => {
    switch (msg.type) {
      case "ready":
        setAgentState("listening");
        break;

      case "connected":
        break;

      case "user_started_speaking":
        // BARGE-IN: Stop playing audio immediately and clear pending text
        stopAudioPlayback();
        pendingAssistantTextRef.current = ""; // Clear any partial response
        setAgentState("listening");
        setPendingTranscript("");
        break;

      case "user_stopped_speaking":
        setAgentState("thinking");
        break;

      case "agent_started_speaking":
        setAgentState("speaking");
        break;

      case "agent_audio_done":
        // Mark current turn as complete - no longer appending to last message
        pendingAssistantTextRef.current = "";
        setAgentState("listening");
        break;

      case "conversation_text": {
        const content = msg.content || "";
        if (msg.role === "user") {
          // User messages: merge consecutive messages in same turn
          setMessages((prev) => {
            const lastMsg = prev[prev.length - 1];

            // If last message is from user and we're in active user turn, append
            if (
              lastMsg &&
              lastMsg.role === "user" &&
              pendingUserTextRef.current
            ) {
              const updated = [...prev];
              updated[updated.length - 1] = {
                ...lastMsg,
                text: lastMsg.text + " " + content,
              };
              return updated;
            } else {
              // First message in this turn - create new
              pendingUserTextRef.current = "active";
              pendingAssistantTextRef.current = ""; // Reset assistant turn
              return [
                ...prev,
                {
                  role: "user",
                  text: content,
                  timestamp: new Date().toISOString(),
                },
              ];
            }
          });
          setPendingTranscript("");
        } else if (msg.role === "assistant") {
          // Assistant messages: merge consecutive messages in same turn
          setMessages((prev) => {
            const lastMsg = prev[prev.length - 1];

            // If last message is from AI and we're in the same turn, append
            if (
              lastMsg &&
              lastMsg.role === "ai" &&
              pendingAssistantTextRef.current
            ) {
              const updated = [...prev];
              updated[updated.length - 1] = {
                ...lastMsg,
                text: lastMsg.text + "\n\n" + content,
              };
              return updated;
            } else {
              // First message in this turn - create new
              pendingAssistantTextRef.current = "active";
              pendingUserTextRef.current = ""; // Reset user turn
              return [
                ...prev,
                {
                  role: "ai",
                  text: content,
                  timestamp: new Date().toISOString(),
                },
              ];
            }
          });
        }

        // Auto scroll
        setTimeout(() => {
          if (chatContainerRef.current) {
            chatContainerRef.current.scrollTop =
              chatContainerRef.current.scrollHeight;
          }
        }, 50);
        break;
      }

      case "agent_thinking":
        break;

      case "function_calling":
        setAgentState("thinking");
        break;

      case "function_call":
        setMessages((prev) => [
          ...prev,
          {
            role: "function",
            type: "call",
            timestamp: new Date().toISOString(),
          },
        ]);
        break;

      case "function_result":
        setMessages((prev) => [
          ...prev,
          {
            role: "function",
            type: "result",
            timestamp: new Date().toISOString(),
          },
        ]);
        // Auto scroll
        setTimeout(() => {
          if (chatContainerRef.current) {
            chatContainerRef.current.scrollTop =
              chatContainerRef.current.scrollHeight;
          }
        }, 50);
        break;

      case "error":
        setError(
          getVoiceLabFailureDescriptor(
            msg,
            "voice_lab.agent.stream",
            describeMessage("voice:lab.failure.conversationInterrupted"),
          ),
        );
        break;
    }
  };

  // Start microphone with 16kHz PCM output
  const startMicrophone = (stream: MediaStream, ws: WebSocket) => {
    const AudioContextCtor =
      window.AudioContext ||
      ((window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext as typeof AudioContext);
    const audioContext = new AudioContextCtor({
      sampleRate: SAMPLE_RATE,
    });

    const source = audioContext.createMediaStreamSource(stream);
    const processor = audioContext.createScriptProcessor(4096, 1, 1);

    processor.onaudioprocess = (e) => {
      if (ws.readyState === WebSocket.OPEN) {
        const inputData = e.inputBuffer.getChannelData(0);

        // Convert Float32 to Int16 PCM
        const buffer = new ArrayBuffer(inputData.length * 2);
        const view = new DataView(buffer);
        for (let i = 0; i < inputData.length; i++) {
          let s = Math.max(-1, Math.min(1, inputData[i]));
          view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        }
        ws.send(buffer);
      }
    };

    source.connect(processor);
    processor.connect(audioContext.destination);

    microphoneRef.current = {
      stream,
      audioContext,
      processor,
      source,
    };
  };

  const stopAgent = () => {
    // Stop audio playback
    stopAudioPlayback();

    // Close WebSocket
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    // Stop microphone
    const mic = microphoneRef.current;
    if (mic) {
      mic.processor.disconnect();
      mic.source.disconnect();
      void mic.audioContext.close();
      mic.stream.getTracks().forEach((track) => track.stop());
      microphoneRef.current = null;
    }

    setIsActive(false);
    setConnectionState("disconnected");
    setAgentState("idle");
    setPendingTranscript("");
  };

  useEffect(() => {
    return () => stopAgent();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Agent state indicator
  const getStateIndicator = () => {
    switch (agentState) {
      case "listening":
        return (
          <Tag color="green">
            <Radio size={12} className="me-1 animate-pulse" />
            {t("voice:lab.agent.states.listening")}
          </Tag>
        );
      case "thinking":
        return (
          <Tag color="amber">
            <Loader2 size={12} className="me-1 animate-spin" />
            {t("voice:lab.agent.states.thinking")}
          </Tag>
        );
      case "speaking":
        return (
          <Tag color="cyan">
            <Volume2 size={12} className="me-1 animate-pulse" />
            {t("voice:lab.agent.states.speaking")}
          </Tag>
        );
      default:
        return <Tag>{t("voice:lab.agent.states.idle")}</Tag>;
    }
  };

  return (
    <div className="w-full">
      {/* Main Grid Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Configuration Column - Left Side */}
        <div className="lg:col-span-4 xl:col-span-3 space-y-4">
          <Card title={t("voice:lab.agent.conversationSettings")}>
            <div className="space-y-4">
              <div>
                <label className="text-xs font-mono text-text-muted">
                  {t("voice:lab.common.assistantService")}
                </label>
                <Select
                  aria-label={t("voice:lab.common.assistantService")}
                  value={config.llm_provider}
                  onChange={(e) =>
                    setConfig({ ...config, llm_provider: e.target.value })
                  }
                  disabled={isActive}
                  options={[
                    {
                      value: "default",
                      label: t("voice:lab.agent.services.defaultGpt"),
                    },
                    {
                      value: "dashscope",
                      label: t("voice:lab.agent.services.dashscopeQwen"),
                    },
                    {
                      value: "deepseek",
                      label: t("voice:lab.agent.services.deepseek"),
                    },
                  ]}
                />
              </div>
              <div>
                <label className="text-xs font-mono text-text-muted">
                  {t("voice:lab.common.voice")}
                </label>
                <Select
                  aria-label={t("voice:lab.common.voice")}
                  value={config.voice}
                  onChange={(e) =>
                    setConfig({ ...config, voice: e.target.value })
                  }
                  disabled={isActive}
                  options={[
                    {
                      value: "aura-2-asteria-en",
                      label: t("voice:lab.agent.voices.asteria"),
                    },
                    {
                      value: "aura-2-luna-en",
                      label: t("voice:lab.agent.voices.luna"),
                    },
                    {
                      value: "aura-2-thalia-en",
                      label: t("voice:lab.agent.voices.thalia"),
                    },
                    {
                      value: "aura-2-orion-en",
                      label: t("voice:lab.agent.voices.orion"),
                    },
                    {
                      value: "aura-2-arcas-en",
                      label: t("voice:lab.agent.voices.arcas"),
                    },
                  ]}
                />
              </div>
              <div>
                <label className="text-xs font-mono text-text-muted">
                  {t("voice:lab.common.conversationInstructions")}
                </label>
                <textarea
                  aria-label={t("voice:lab.common.conversationInstructions")}
                  className="w-full text-xs p-2 bg-surface-canvas border border-border rounded resize-none"
                  value={config.system_prompt}
                  onChange={(e) =>
                    setConfig({ ...config, system_prompt: e.target.value })
                  }
                  disabled={isActive}
                  rows={2}
                />
              </div>
              <div>
                <label className="text-xs font-mono text-text-muted">
                  {t("voice:lab.common.greeting")}
                </label>
                <input
                  aria-label={t("voice:lab.common.greeting")}
                  type="text"
                  className="w-full text-xs p-2 bg-surface-canvas border border-border rounded"
                  value={config.greeting}
                  onChange={(e) =>
                    setConfig({ ...config, greeting: e.target.value })
                  }
                  disabled={isActive}
                />
              </div>
              <div className="flex items-center justify-between py-1">
                <div>
                  <label className="text-xs font-mono text-text-muted">
                    {t("voice:lab.agent.learningTools")}
                  </label>
                  <p className="text-[10px] text-text-muted/60">
                    {t("voice:lab.agent.learningToolsDescription")}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={t("voice:lab.agent.useLearningTools")}
                  aria-pressed={config.functions_enabled}
                  className={`relative w-10 h-5 rounded-full transition-colors ${config.functions_enabled ? "bg-status-info-fg" : "bg-surface-raised/50"}`}
                  onClick={() =>
                    setConfig({
                      ...config,
                      functions_enabled: !config.functions_enabled,
                    })
                  }
                  disabled={isActive}
                >
                  <span
                    className={`absolute start-0.5 top-0.5 h-4 w-4 rounded-full bg-surface-raised transition-transform ${config.functions_enabled ? "ltr:translate-x-5 rtl:-translate-x-5" : "translate-x-0"}`}
                  />
                </button>
              </div>

              <Button
                fullWidth
                variant={isActive ? "danger" : "primary"}
                onClick={isActive ? stopAgent : startAgent}
                isLoading={connectionState === "connecting"}
              >
                {isActive ? (
                  <>
                    {" "}
                    <MicOff size={16} className="me-2" />
                    {t("voice:lab.agent.endSession")}
                  </>
                ) : (
                  <>
                    {" "}
                    <Mic size={16} className="me-2" />
                    {t("voice:lab.agent.startConversation")}
                  </>
                )}
              </Button>

              {/* Agent State */}
              {isActive && (
                <div className="flex justify-center">{getStateIndicator()}</div>
              )}

              {error && (
                <div
                  role="alert"
                  className="text-status-error-fg text-xs p-2 bg-status-error-fg/10 rounded"
                >
                  {formatMessage(error)}
                </div>
              )}
            </div>
          </Card>

          {/* Info Card - Collapsible on smaller screens */}
          <div className="hidden lg:block">
            <Card title={t("voice:lab.agent.infoTitle")}>
              <p className="text-xs text-text-muted leading-relaxed">
                {t("voice:lab.agent.infoDescription")}
                {config.functions_enabled && (
                  <>
                    <br />
                    <br />
                    <strong>{t("voice:lab.agent.learningTools")}:</strong>{" "}
                    {t("voice:lab.agent.learningToolsHelp")}
                  </>
                )}
              </p>
            </Card>
          </div>
        </div>

        {/* Chat Column - Right Side */}
        <div className="lg:col-span-8 xl:col-span-9">
          <Card
            title={t("voice:conversation.defaultTitle")}
            className="h-full flex flex-col"
          >
            <div
              ref={chatContainerRef}
              className="flex-grow overflow-y-auto space-y-3 p-4 bg-surface-canvas rounded-md min-h-[400px] max-h-[500px]"
            >
              {messages.length === 0 && (
                <div className="text-center text-text-muted/30 py-10">
                  <Bot size={48} className="mx-auto mb-2" />
                  <p>{t("voice:lab.agent.startSpeaking")}</p>
                  <p className="text-xs mt-2">
                    {t("voice:lab.agent.assistantGreets")}
                  </p>
                </div>
              )}

              {messages.map((msg, i) => {
                // Function call/result messages
                if (msg.role === "function") {
                  return (
                    <div key={i} className="flex justify-center">
                      <div className="max-w-[90%] rounded-lg p-2 bg-action-secondary-bg/10 border border-action-secondary-bg/30 text-action-secondary-bg">
                        <div className="flex items-center gap-2 text-xs">
                          <Wrench size={12} />
                          <span className="font-mono truncate">
                            {t(
                              msg.type === "call"
                                ? "voice:lab.agent.lookingUpSupport"
                                : "voice:lab.agent.supportReady",
                            )}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                }

                // User/AI messages
                return (
                  <div
                    key={i}
                    className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                  >
                    <div
                      className={`max-w-[80%] rounded-lg p-3 ${
                        msg.role === "user"
                          ? "bg-surface-raised/50 border border-border/10 text-text-primary"
                          : "bg-status-info-fg/5 border border-status-info-fg/20 text-status-info-fg"
                      }`}
                    >
                      <div className="flex items-center gap-2 mb-1 opacity-50 text-xs">
                        {msg.role === "user" ? (
                          <User size={12} />
                        ) : (
                          <Bot size={12} />
                        )}
                        <span>
                          {t(
                            msg.role === "user"
                              ? "voice:lab.agent.roles.you"
                              : "voice:lab.agent.roles.ai",
                          )}
                        </span>
                      </div>
                      <p className="text-sm leading-relaxed">{msg.text}</p>
                    </div>
                  </div>
                );
              })}

              {/* Live pending transcript */}
              {pendingTranscript && (
                <div className="flex justify-end">
                  <div className="max-w-[80%] rounded-lg p-3 bg-surface-raised/50 border border-border/20 border-dashed text-text-primary/70 animate-pulse">
                    <div className="flex items-center gap-2 mb-1 opacity-50 text-xs">
                      <User size={12} />
                      <span>{t("voice:lab.agent.roles.speaking")}</span>
                    </div>
                    <p className="text-sm leading-relaxed italic">
                      {pendingTranscript}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
};

export default DeepgramVoiceAgent;
