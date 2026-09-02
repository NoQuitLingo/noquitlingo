import { useState, useEffect, useRef } from "react";
import { Card, Button, Tag } from "../ui";
import { Mic, MicOff, AlertCircle } from "lucide-react";
import { getAccessToken } from "../../api/auth";
import { resolveAuthedWsUrl } from "../../utils/backendEndpoint";
import { getVoiceLabFailureMessage } from "./voiceLabFailure";

type ConnectionState = "disconnected" | "connecting" | "connected" | "error";

interface DeepgramMessage {
  type?: "transcript" | "error";
  text?: string;
  message?: string;
}

const DeepgramLive = () => {
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("disconnected");
  const [error, setError] = useState<string | null>(null);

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
              getVoiceLabFailureMessage(
                msg,
                "voice_lab.live_transcription.stream",
                "Live transcription was interrupted. Start it again to retry.",
              ),
            );
          }
        } catch {
          // ignore
        }
      };

      ws.onerror = (errorEvent) => {
        setError(
          getVoiceLabFailureMessage(
            errorEvent,
            "voice_lab.live_transcription.connection",
            "Live transcription couldn't connect. Check your connection and try again.",
          ),
        );
        setConnectionState("error");
      };

      setIsListening(true);
    } catch (error) {
      setError(
        getVoiceLabFailureMessage(
          error,
          "voice_lab.live_transcription.start",
          "Live transcription couldn't start. Check microphone permissions and try again.",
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
      <Card title="Deepgram Control">
        <div className="space-y-6">
          <div className="p-4 bg-surface-raised rounded border border-border">
            <div className="flex items-center justify-between mb-4">
              <span className="text-xs font-mono text-text-muted uppercase font-bold">
                State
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
                {connectionState.toUpperCase()}
              </Tag>
            </div>

            {error && (
              <div
                role="alert"
                className="mb-4 p-2 bg-status-error-fg/10 border border-status-error-fg/50 text-status-error-fg text-xs rounded flex items-start gap-2"
              >
                <AlertCircle size={14} className="mt-0.5 shrink-0" />
                <span>{error}</span>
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
                  <MicOff size={16} className="mr-2" /> Stop Transcription{" "}
                </>
              ) : (
                <>
                  {" "}
                  <Mic size={16} className="mr-2" /> Start Transcription{" "}
                </>
              )}
            </Button>

            <p className="mt-3 text-xs text-text-muted text-center">
              Uses Deepgram "Nova-3" Model via Proxy.
            </p>
          </div>
        </div>
      </Card>

      <Card
        title="Live Transcript"
        className="min-h-[300px] flex flex-col relative"
      >
        {transcript ? (
          <div className="flex-grow bg-surface-raised p-4 rounded border border-border font-serif text-lg leading-relaxed whitespace-pre-wrap animate-in fade-in h-64 overflow-y-auto">
            {transcript}
          </div>
        ) : (
          <div className="flex-grow flex items-center justify-center text-text-muted/30 font-mono text-sm h-64">
            {isListening ? "Listening..." : "Ready to transcribe..."}
          </div>
        )}
        {transcript && (
          <div className="absolute top-4 right-4">
            <Button variant="ghost" size="sm" onClick={() => setTranscript("")}>
              Clear
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
};

export default DeepgramLive;
