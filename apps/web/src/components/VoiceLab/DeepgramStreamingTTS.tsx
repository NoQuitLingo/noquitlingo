import React, { useState, useEffect, useRef } from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
  type MessageKey,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { Card, Button, Tag, Select } from "../ui";
import { Play } from "lucide-react";
import { resolveWsUrl } from "../../utils/backendEndpoint";
import {
  getVoiceLabFailureDescriptor,
  reportVoiceLabFailure,
} from "./voiceLabFailure";

type ConnectionState = "disconnected" | "connecting" | "connected" | "error";

const CONNECTION_LABELS: Record<ConnectionState, MessageKey> = {
  disconnected: "voice:practice.statuses.disconnected",
  connecting: "voice:lab.states.connecting",
  connected: "voice:lab.states.connected",
  error: "voice:lab.states.error",
};

interface ServerMessage {
  type?: string;
  message?: string;
}

const DeepgramStreamingTTS = () => {
  const { formatMessage, formatter, t } = useI18n();
  const [textInput, setTextInput] = useState(
    "Hello! This is a streaming speech test.",
  );
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("disconnected");
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [voice, setVoice] = useState("aura-2-asteria-en");
  const [bufferStatus, setBufferStatus] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioQueueRef = useRef<Int16Array[]>([]);
  const isProcessingRef = useRef(false);
  const nextStartTimeRef = useRef(0);

  const setupAudioContext = () => {
    if (!audioContextRef.current) {
      const AudioContextCtor =
        window.AudioContext ||
        ((window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext as typeof AudioContext);
      audioContextRef.current = new AudioContextCtor({ sampleRate: 24000 });
    } else if (audioContextRef.current.state === "suspended") {
      void audioContextRef.current.resume().catch((error) => {
        reportVoiceLabFailure(error, "voice_lab.streaming_tts.audio_resume");
      });
    }
    return audioContextRef.current;
  };

  const processAudioQueue = async () => {
    if (isProcessingRef.current || audioQueueRef.current.length === 0) return;

    isProcessingRef.current = true;

    try {
      const ctx = setupAudioContext();

      while (audioQueueRef.current.length > 0) {
        const chunk = audioQueueRef.current.shift();
        if (!chunk) continue;
        setBufferStatus((prev) => Math.max(0, prev - 1));

        // Decode audio data
        // Note: The first chunk has WAV header, subsequent chunks might be raw PCM if concatenated?
        // Deepgram Streaming TTS sends raw PCM usually if container=none, OR container=wav sends full wav.
        // Our backend sends WAV header first, then raw PCM chunks.
        // AudioContext.decodeAudioData expects complete file structure usually, or specific frames.
        // Streaming decode is tricky with decodeAudioData.
        // BETTER STRATEGY:
        // Since backend sends linear16 PCM (plus header on first chunk), we can manually parse/play raw PCM
        // to avoid decodeAudioData issues with partial chunks.
        // Or accumulate?
        //
        // Let's rely on decodeAudioData being smart enough if we strip the header from subsequent chunks? No.
        //
        // Correct approach for Raw PCM (Linear16):
        // 1. Convert Int16 bytes to Float32
        // 2. Play with AudioBufferSource

        // Let's assume we receive raw PCM bytes (except first chunk has header).
        // Actually the backend sends header ONLY for the first chunk to act like a WAV file if saved.
        // For live playback, we should ignore header and play raw PCM.
        //
        // Let's just create a raw audio handler.

        const rawData = new Int16Array(
          chunk.buffer,
          chunk.byteOffset,
          chunk.byteLength / 2,
        );
        const float32Data = new Float32Array(rawData.length);
        for (let i = 0; i < rawData.length; i++) {
          float32Data[i] = rawData[i] / 0x8000;
        }

        const buffer = ctx.createBuffer(1, float32Data.length, 24000); // 24kHz match backend
        buffer.getChannelData(0).set(float32Data);

        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);

        // Schedule playback
        const startTime = Math.max(ctx.currentTime, nextStartTimeRef.current);
        source.start(startTime);
        nextStartTimeRef.current = startTime + buffer.duration;
      }
    } catch (error) {
      setError(
        getVoiceLabFailureDescriptor(
          error,
          "voice_lab.streaming_tts.audio_process",
          describeMessage("voice:lab.failure.generatedAudioPlayback"),
        ),
      );
    }

    isProcessingRef.current = false;

    // Check if more arrived
    if (audioQueueRef.current.length > 0) void processAudioQueue();
  };

  const connectWebSocket = () => {
    if (wsRef.current) return;

    try {
      setConnectionState("connecting");
      setError(null);

      const wsUrl = resolveWsUrl(
        `/api/voice-lab/deepgram/streaming-tts?voice=${voice}`,
      );

      const ws = new WebSocket(wsUrl);
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      ws.onopen = () => {
        setConnectionState("connected");
      };

      ws.onmessage = (event) => {
        try {
          if (typeof event.data === "string") {
            const msg = JSON.parse(event.data) as ServerMessage;
            if (msg.type === "error") {
              setError(
                getVoiceLabFailureDescriptor(
                  msg,
                  "voice_lab.streaming_tts.stream",
                  describeMessage(
                    "voice:lab.failure.audioGenerationInterrupted",
                  ),
                ),
              );
            }
          } else if (event.data instanceof ArrayBuffer) {
            let data = event.data;
            const view = new DataView(data);

            if (data.byteLength > 44 && view.getUint32(0) === 0x52494646) {
              data = data.slice(44);
            }

            audioQueueRef.current.push(new Int16Array(data));
            setBufferStatus((prev) => prev + 1);
            void processAudioQueue();
          }
        } catch (error) {
          reportVoiceLabFailure(
            error,
            "voice_lab.streaming_tts.message_process",
          );
          setError(
            describeMessage("voice:lab.failure.audioGenerationReconnect"),
          );
        }
      };

      ws.onerror = (errorEvent) => {
        setError(
          getVoiceLabFailureDescriptor(
            errorEvent,
            "voice_lab.streaming_tts.connection",
            describeMessage("voice:lab.failure.audioGenerationConnect"),
          ),
        );
        setConnectionState("error");
      };

      ws.onclose = () => {
        setConnectionState("disconnected");
        wsRef.current = null;
      };
    } catch (error) {
      setError(
        getVoiceLabFailureDescriptor(
          error,
          "voice_lab.streaming_tts.connect",
          describeMessage("voice:lab.failure.audioGenerationConnect"),
        ),
      );
      setConnectionState("error");
    }
  };

  const speakText = () => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      connectWebSocket();
      // Wait for open? Or assume user clicks twice.
      // Better to connect on mount or explicitly.
      return;
    }

    // Init Audio Context on user gesture
    setupAudioContext();

    // Send text
    wsRef.current.send(
      JSON.stringify({
        type: "text",
        content: textInput,
      }),
    );

    // Allow chaining, but also we can flush
    wsRef.current.send(JSON.stringify({ type: "flush" }));
  };

  const disconnect = () => {
    if (wsRef.current) {
      wsRef.current.send(JSON.stringify({ type: "close" }));
      wsRef.current.close();
      wsRef.current = null;
    }
    setConnectionState("disconnected");
  };

  // Connect on mount? Or manual? Manual is safer for quotas.
  useEffect(() => {
    return () => disconnect();
  }, []);

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
      <Card title={t("voice:lab.streamingTts.title")}>
        <div className="space-y-6">
          <div className="p-4 bg-surface-raised rounded border border-border">
            <div className="flex items-center justify-between mb-4">
              <span className="text-xs font-mono text-text-muted uppercase font-bold">
                {t("voice:lab.common.status")}
              </span>
              <Tag
                aria-live="polite"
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

            <div className="mb-4">
              <Select
                label={t("voice:lab.common.voice")}
                aria-label={t("voice:lab.common.voice")}
                value={voice}
                onChange={(e) => setVoice(e.target.value)}
                disabled={connectionState === "connected"}
                options={[
                  {
                    value: "aura-2-asteria-en",
                    label: t("voice:lab.streamingTts.voices.asteria"),
                  },
                  {
                    value: "aura-2-luna-en",
                    label: t("voice:lab.streamingTts.voices.luna"),
                  },
                  {
                    value: "aura-2-stella-en",
                    label: t("voice:lab.streamingTts.voices.stella"),
                  },
                  {
                    value: "aura-2-athena-en",
                    label: t("voice:lab.streamingTts.voices.athena"),
                  },
                ]}
              />
            </div>

            {connectionState !== "connected" ? (
              <Button
                fullWidth
                onClick={connectWebSocket}
                isLoading={connectionState === "connecting"}
              >
                {t("voice:lab.common.connectVoiceService")}
              </Button>
            ) : (
              <Button fullWidth variant="danger" onClick={disconnect}>
                {t("voice:lab.common.disconnect")}
              </Button>
            )}

            <div className="mt-4 text-xs font-mono text-text-muted">
              {t("voice:lab.streamingTts.audioQueued", {
                amount:
                  bufferStatus > 0
                    ? t("voice:lab.streamingTts.queuedParts", {
                        count: bufferStatus,
                        formattedCount: formatter.formatNumber(bufferStatus),
                      })
                    : t("voice:lab.common.no"),
              })}
            </div>
          </div>
        </div>
      </Card>

      <Card title={t("voice:lab.streamingTts.textTitle")}>
        <div className="flex flex-col h-full space-y-4">
          <textarea
            aria-label={t("voice:lab.tts.textLabel")}
            className="w-full flex-grow p-3 bg-surface-canvas border border-border rounded font-serif text-lg focus:border-status-info-fg outline-none resize-none min-h-[150px]"
            value={textInput}
            onChange={(e) => setTextInput(e.target.value)}
            placeholder={t("voice:lab.streamingTts.placeholder")}
          />

          <div className="flex gap-2">
            <Button
              className="flex-1"
              variant="primary"
              onClick={speakText}
              disabled={connectionState !== "connected" || !textInput}
            >
              <Play size={16} className="me-2" />
              {t("voice:lab.streamingTts.speakText")}
            </Button>
            <Button variant="ghost" onClick={() => setTextInput("")}>
              {t("voice:lab.common.clear")}
            </Button>
          </div>

          {error && (
            <div
              role="alert"
              className="p-2 bg-status-error-fg/10 border border-status-error-fg/50 text-status-error-fg text-xs rounded"
            >
              {formatMessage(error)}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
};

export default DeepgramStreamingTTS;
