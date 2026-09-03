import { useState, useEffect, useRef } from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
  type MessageKey,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { Card, Button, Tag } from "../ui";
import { Mic, MicOff, AlertCircle } from "lucide-react";
import { getAccessToken } from "../../api/auth";
import { resolveAuthedWsUrl } from "../../utils/backendEndpoint";
import { getVoiceLabFailureDescriptor } from "./voiceLabFailure";

type ConnectionState = "disconnected" | "connecting" | "connected" | "error";

const CONNECTION_LABELS: Record<ConnectionState, MessageKey> = {
  disconnected: "voice:practice.statuses.disconnected",
  connecting: "voice:lab.states.connecting",
  connected: "voice:lab.states.connected",
  error: "voice:lab.states.error",
};

interface DeepgramMessage {
  type?: "transcript" | "error";
  text?: string;
  message?: string;
}

const DeepgramLive = () => {
  const { formatMessage, t } = useI18n();
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("disconnected");
  const [error, setError] = useState<MessageDescriptor | null>(null);

  const microphoneRef = useRef<MediaRecorder | null>(null);
  const connectionRef = useRef<WebSocket | null>(null);

  const startDeepgram = async () => {
    try {
      setConnectionState("connecting");
      setError(null);
      setTranscript("");

      // 1. Setup Microphone
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      // 2. Setup WebSocket Proxy
      // Use nova-3 as default model
      const token = await getAccessToken();
      const wsUrl = resolveAuthedWsUrl(
        "/api/voice-lab/deepgram/live-stt?model=nova-3",
        token,
      );

      const ws = new WebSocket(wsUrl);
      connectionRef.current = ws;

      ws.onopen = () => {
        setConnectionState("connected");
        startMicrophone(stream, ws);
      };

      ws.onclose = () => {
        setConnectionState("disconnected");
        stopMicrophone(); // Ensure mic stops
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as DeepgramMessage;
          if (msg.type === "transcript") {
            if (msg.text) {
              setTranscript((prev) => prev + (prev ? " " : "") + msg.text);
            }
          } else if (msg.type === "error") {
            setError(
              getVoiceLabFailureDescriptor(
                msg,
                "voice_lab.live_transcription.stream",
                describeMessage(
                  "voice:lab.failure.liveTranscriptionInterrupted",
                ),
              ),
            );
          }
        } catch {
          // ignore
        }
      };

      ws.onerror = (errorEvent) => {
        setError(
          getVoiceLabFailureDescriptor(
            errorEvent,
            "voice_lab.live_transcription.connection",
            describeMessage("voice:lab.failure.liveTranscriptionConnect"),
          ),
        );
        setConnectionState("error");
      };

      setIsListening(true);
    } catch (error) {
      setError(
        getVoiceLabFailureDescriptor(
          error,
          "voice_lab.live_transcription.start",
          describeMessage("voice:lab.failure.liveTranscriptionStart"),
        ),
      );
      setConnectionState("error");
      stopMicrophone();
    }
  };

  const startMicrophone = (stream: MediaStream, ws: WebSocket) => {
    const mediaRecorder = new MediaRecorder(stream, { mimeType: "audio/webm" });
    microphoneRef.current = mediaRecorder;

    mediaRecorder.ondataavailable = (event: BlobEvent) => {
      if (event.data.size > 0 && ws.readyState === WebSocket.OPEN) {
        ws.send(event.data);
      }
    };

    mediaRecorder.start(250);
  };

  const stopDeepgram = () => {
    if (connectionRef.current) {
      connectionRef.current.close();
      connectionRef.current = null;
    }
    stopMicrophone();
    setConnectionState("disconnected");
    setIsListening(false);
  };

  const stopMicrophone = () => {
    if (microphoneRef.current) {
      if (microphoneRef.current.state !== "inactive") {
        microphoneRef.current.stop();
        microphoneRef.current.stream
          .getTracks()
          .forEach((track) => track.stop());
      }
      microphoneRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopDeepgram();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
      <Card title={t("voice:lab.transcriptionTools.deepgramControl")}>
        <div className="space-y-6">
          <div className="p-4 bg-surface-raised rounded border border-border">
            <div className="flex items-center justify-between mb-4">
              <span className="text-xs font-mono text-text-muted uppercase font-bold">
                {t("voice:lab.common.state")}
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
                  <MicOff size={16} className="mr-2" />
                  {t("voice:lab.common.stopTranscription")}
                </>
              ) : (
                <>
                  {" "}
                  <Mic size={16} className="mr-2" />
                  {t("voice:lab.common.startTranscription")}
                </>
              )}
            </Button>

            <p className="mt-3 text-xs text-text-muted text-center">
              {t("voice:lab.transcriptionTools.usesNovaProxy")}
            </p>
          </div>
        </div>
      </Card>

      <Card
        title={t("voice:lab.common.liveTranscript")}
        className="min-h-[300px] flex flex-col relative"
      >
        {transcript ? (
          <div className="flex-grow bg-surface-raised p-4 rounded border border-border font-serif text-lg leading-relaxed whitespace-pre-wrap animate-in fade-in h-64 overflow-y-auto">
            {transcript}
          </div>
        ) : (
          <div className="flex-grow flex items-center justify-center text-text-muted/30 font-mono text-sm h-64">
            {t(
              isListening
                ? "voice:lab.common.listening"
                : "voice:lab.common.readyToTranscribe",
            )}
          </div>
        )}
        {transcript && (
          <div className="absolute top-4 right-4">
            <Button variant="ghost" size="sm" onClick={() => setTranscript("")}>
              {t("voice:lab.common.clear")}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
};

export default DeepgramLive;
