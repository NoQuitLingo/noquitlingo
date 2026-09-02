import { useState, useRef, useEffect } from "react";
import { Card, Button, Tag } from "../ui";
import { Radio, Activity, XCircle, Terminal } from "lucide-react";
import { resolveWsUrl } from "../../utils/backendEndpoint";
import {
  getVoiceLabFailureMessage,
  reportVoiceLabFailure,
} from "./voiceLabFailure";

interface LiveProviderConfig {
  [key: string]: unknown;
}

interface LiveConfig {
  [provider: string]: LiveProviderConfig;
}

interface TranscriptItem {
  isUser: boolean;
  text: string;
}

interface RealtimeConversationClient {
  connect: (options: { systemInstruction: string }) => Promise<void>;
  disconnect: () => void;
  onDisconnect?: () => void;
  onTranscript?: (text: string, isUser: boolean) => void;
  onError?: (err: string) => void;
}

interface LivePanelProps {
  config?: LiveConfig | null;
  fixedProvider?: string | null;
}

const LivePanel = ({ config, fixedProvider = null }: LivePanelProps) => {
  const [provider, setProvider] = useState(fixedProvider || "deepgram");
  const [isConnected, setIsConnected] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [transcript, setTranscript] = useState<TranscriptItem[]>([]);
  const [status, setStatus] = useState("");

  const wsRef = useRef<WebSocket | null>(null);
  const voiceClientRef = useRef<RealtimeConversationClient | null>(null);
  const logsEndRef = useRef<HTMLDivElement | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const appendLog = (msg: string) => {
    setLogs((prev) =>
      [...prev, `[${new Date().toLocaleTimeString()}] ${msg}`].slice(-50),
    );
  };

  // Auto-scroll logs
  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // Auto-scroll transcript
  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [transcript]);

  const toggleConnection = async () => {
    if (isConnected) {
      // Disconnect
      if (voiceClientRef.current) {
        voiceClientRef.current.disconnect();
        voiceClientRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      setIsConnected(false);
      setStatus("");
      appendLog("Disconnected.");
    } else {
      // Connect
      setIsConnected(true);
      setStatus("Connecting…");
      setTranscript([]); // Clear previous transcript

      if (provider === "google") {
        // Use Real Gemini Live Client
        try {
          const module = await import("../../api/realtime-conversation");
          const client =
            new module.RealtimeConversationClient() as RealtimeConversationClient;

          client.onDisconnect = () => {
            setIsConnected(false);
            setStatus("");
            appendLog("Connection closed.");
            voiceClientRef.current = null;
          };

          client.onTranscript = (text, isUser) => {
            // Append to transcript
            setTranscript((prev) => {
              const last = prev[prev.length - 1];
              // Simple logic: if same role, can stick together or just separate blocks?
              // Live usually streams chunks.
              // Let's just append blocks for readability for now, or update last if same role?
              // For simplicity in this panel: just append everything as new line if it's substantial,
              // or update last if it's partial?
              // The api implementation sends chunks. Let's accumulate.
              if (last && last.isUser === isUser) {
                return [
                  ...prev.slice(0, -1),
                  { ...last, text: last.text + text },
                ];
              }
              return [...prev, { isUser, text }];
            });
          };

          client.onError = (errorMessage) => {
            appendLog(
              getVoiceLabFailureMessage(
                { message: errorMessage },
                "voice_lab.live_conversation.stream",
                "The live conversation was interrupted. Disconnect and try again.",
              ),
            );
            setStatus("Connection interrupted");
          };

          await client.connect({
            systemInstruction: "You are a helpful assistant in the Voice Lab.",
          });

          voiceClientRef.current = client;
          setStatus("Listening…");
          appendLog("Live conversation connected.");
        } catch (error) {
          appendLog(
            getVoiceLabFailureMessage(
              error,
              "voice_lab.live_conversation.connect",
              "The live conversation couldn't connect. Check microphone permissions and try again.",
            ),
          );
          setIsConnected(false);
          setStatus("Connection unavailable");
        }
      } else {
        // Fallback Echo / Other Providers
        const url = resolveWsUrl(`/api/voice-lab/live/${provider}`);

        const ws = new WebSocket(url);

        ws.onopen = () => {
          appendLog("Connected.");
          ws.send("Hello from Frontend!");
          setStatus("Connected");
        };

        ws.onmessage = (event) => {
          try {
            JSON.parse(event.data);
            appendLog("Message received.");
          } catch (error) {
            reportVoiceLabFailure(
              error,
              "voice_lab.live_conversation.message_parse",
            );
          }
        };

        ws.onclose = () => {
          setIsConnected(false);
          setStatus("");
          appendLog("Connection closed.");
        };

        ws.onerror = (errorEvent) => {
          appendLog(
            getVoiceLabFailureMessage(
              errorEvent,
              "voice_lab.live_conversation.socket",
              "The connection was interrupted. Disconnect and try again.",
            ),
          );
          setStatus("Connection interrupted");
        };

        wsRef.current = ws;
      }
    }
  };

  useEffect(() => {
    return () => {
      if (wsRef.current) wsRef.current.close();
      if (voiceClientRef.current) voiceClientRef.current.disconnect();
    };
  }, []);

  // Simple Input Simulator
  const sendTestMessage = () => {
    if (wsRef.current && isConnected) {
      wsRef.current.send("Ping " + Date.now());
      appendLog("Connection test sent.");
    }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
      <Card title="Live Connection">
        <div className="space-y-6">
          {!fixedProvider && (
            <div className="space-y-1">
              <label className="text-xs font-mono font-bold text-text-muted uppercase">
                Voice service
              </label>
              <select
                aria-label="Voice service"
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                disabled={isConnected}
                className="w-full bg-surface-raised border border-border text-text-primary px-4 py-2.5 text-sm font-mono focus:border-status-info-fg focus:outline-none disabled:opacity-50"
              >
                {config &&
                  Object.keys(config).map((p) => (
                    <option key={p} value={p}>
                      {p.toUpperCase()}
                    </option>
                  ))}
              </select>
            </div>
          )}

          <div className="p-4 bg-surface-raised rounded border border-border">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-mono text-text-muted uppercase font-bold">
                Status
              </span>
              <Tag color={isConnected ? "green" : "gray"}>
                {isConnected ? "CONNECTED" : "NOT CONNECTED"}
              </Tag>
            </div>

            <Button
              fullWidth
              variant={isConnected ? "danger" : "primary"}
              onClick={toggleConnection}
            >
              {isConnected ? (
                <>
                  {" "}
                  <XCircle size={16} className="mr-2" /> Disconnect{" "}
                </>
              ) : (
                <>
                  {" "}
                  <Radio size={16} className="mr-2" /> Connect live voice{" "}
                </>
              )}
            </Button>
          </div>

          <Button
            fullWidth
            variant="ghost"
            disabled={!isConnected}
            onClick={sendTestMessage}
          >
            <Activity size={16} className="mr-2" /> Test connection
          </Button>
        </div>
      </Card>

      <Card className="min-h-[400px] bg-surface-canvas border-border font-mono text-xs p-0 overflow-hidden flex flex-col">
        <div className="bg-surface-raised px-4 py-2 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal size={12} className="text-status-info-fg" />
            <span className="font-bold text-text-muted">CONNECTION EVENTS</span>
          </div>
          <span
            aria-live="polite"
            className="text-xs font-mono text-status-error-fg animate-pulse"
          >
            {status}
          </span>
        </div>
        <div className="p-4 h-32 overflow-y-auto space-y-1 text-action-primary-bg/80 border-b border-border">
          {logs.map((log, i) => (
            <div
              key={i}
              className="break-all border-b border-border/10 pb-0.5 mb-0.5"
            >
              {log}
            </div>
          ))}
          <div ref={logsEndRef} />
        </div>

        {/* Transcript Area */}
        <div className="flex-1 flex flex-col min-h-0 bg-surface-card">
          <div className="bg-surface-raised px-4 py-2 border-b border-border flex items-center gap-2">
            <Radio size={12} className="text-status-error-fg" />
            <span className="font-bold text-text-muted">LIVE TRANSCRIPT</span>
          </div>
          <div className="p-4 overflow-y-auto space-y-4 flex-1">
            {transcript.length === 0 && (
              <div className="text-text-muted/30 italic text-center mt-10">
                Waiting for speech…
              </div>
            )}
            {transcript.map((msg, i) => (
              <div
                key={i}
                className={`flex ${msg.isUser ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[80%] p-3 rounded text-sm font-mono border ${msg.isUser ? "bg-surface-raised border-status-info-fg text-text-primary" : "bg-surface-canvas border-status-error-fg text-status-error-fg"}`}
                >
                  {msg.text}
                </div>
              </div>
            ))}
            <div ref={transcriptEndRef} />
          </div>
        </div>
      </Card>
    </div>
  );
};

export default LivePanel;
