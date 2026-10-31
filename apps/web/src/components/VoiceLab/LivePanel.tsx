import { useState, useRef, useEffect } from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useUsageCapabilities } from "@lumoralingo/shared";
import { Card, Button, Tag } from "../ui";
import { Radio, Activity, XCircle, Terminal } from "lucide-react";
import { resolveWsUrl } from "../../utils/backendEndpoint";
import {
  getVoiceLabFailureDescriptor,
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

interface LiveLog {
  timestamp: number;
  message: MessageDescriptor;
}

interface RealtimeConversationClient {
  connect: (options: { systemInstruction: string }) => Promise<void>;
  disconnect: () => void;
  onDisconnect?: () => void;
  onTranscript?: (text: string, isUser: boolean) => void;
  onError?: (err: unknown) => void;
}

interface LivePanelProps {
  config?: LiveConfig | null;
  fixedProvider?: string | null;
}

const LivePanel = ({ config, fixedProvider = null }: LivePanelProps) => {
  const { formatMessage, formatter, t } = useI18n();
  const usage = useUsageCapabilities();
  const [provider, setProvider] = useState(fixedProvider || "deepgram");
  const [isConnected, setIsConnected] = useState(false);
  const [logs, setLogs] = useState<LiveLog[]>([]);
  const [transcript, setTranscript] = useState<TranscriptItem[]>([]);
  const [status, setStatus] = useState<MessageDescriptor | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const voiceClientRef = useRef<RealtimeConversationClient | null>(null);
  const logsEndRef = useRef<HTMLDivElement | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const appendLog = (message: MessageDescriptor) => {
    setLogs((prev) => [...prev, { timestamp: Date.now(), message }].slice(-50));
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
      setStatus(null);
      appendLog(describeMessage("voice:lab.events.disconnected"));
    } else {
      if (!usage.canGenerate("realtime_conversation")) return;
      // Connect
      setIsConnected(true);
      setStatus(describeMessage("voice:lab.states.connecting"));
      setTranscript([]); // Clear previous transcript

      if (provider === "google") {
        // Use Real Gemini Live Client
        try {
          const module = await import("../../api/realtime-conversation");
          const client =
            new module.RealtimeConversationClient() as RealtimeConversationClient;

          client.onDisconnect = () => {
            setIsConnected(false);
            setStatus(null);
            appendLog(describeMessage("voice:lab.liveLogs.closed"));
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
            usage.reportFailure("realtime_conversation", errorMessage);
            appendLog(
              getVoiceLabFailureDescriptor(
                errorMessage,
                "voice_lab.live_conversation.stream",
                describeMessage(
                  "voice:lab.failure.liveConversationInterrupted",
                ),
              ),
            );
            setStatus(
              describeMessage("voice:lab.events.connectionInterrupted"),
            );
          };

          await client.connect({
            systemInstruction: "You are a helpful assistant in the Voice Lab.",
          });

          voiceClientRef.current = client;
          setStatus(describeMessage("voice:lab.common.listening"));
          appendLog(
            describeMessage("voice:lab.events.liveConversationConnected"),
          );
        } catch (error) {
          appendLog(
            getVoiceLabFailureDescriptor(
              error,
              "voice_lab.live_conversation.connect",
              describeMessage("voice:lab.failure.liveConversationConnect"),
            ),
          );
          setIsConnected(false);
          setStatus(describeMessage("voice:lab.states.unavailable"));
        }
      } else {
        // Fallback Echo / Other Providers
        const url = resolveWsUrl(`/api/voice-lab/live/${provider}`);

        const ws = new WebSocket(url);

        ws.onopen = () => {
          appendLog(describeMessage("voice:lab.events.connected"));
          ws.send("Hello from Frontend!");
          setStatus(describeMessage("voice:lab.states.connected"));
        };

        ws.onmessage = (event) => {
          try {
            JSON.parse(event.data);
            appendLog(describeMessage("voice:lab.events.messageReceived"));
          } catch (error) {
            reportVoiceLabFailure(
              error,
              "voice_lab.live_conversation.message_parse",
            );
          }
        };

        ws.onclose = () => {
          setIsConnected(false);
          setStatus(null);
          appendLog(describeMessage("voice:lab.liveLogs.closed"));
        };

        ws.onerror = (errorEvent) => {
          appendLog(
            getVoiceLabFailureDescriptor(
              errorEvent,
              "voice_lab.live_conversation.socket",
              describeMessage("voice:lab.failure.connectionInterrupted"),
            ),
          );
          setStatus(describeMessage("voice:lab.events.connectionInterrupted"));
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
      appendLog(describeMessage("voice:lab.events.connectionTestSent"));
    }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
      <Card title={t("voice:lab.connectivity.title")}>
        <div className="space-y-6">
          {!fixedProvider && (
            <div className="space-y-1">
              <label className="text-xs font-mono font-bold text-text-muted uppercase">
                {t("voice:lab.common.voiceService")}
              </label>
              <select
                aria-label={t("voice:lab.common.voiceService")}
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
                {t("voice:lab.common.status")}
              </span>
              <Tag color={isConnected ? "green" : "gray"}>
                {t(
                  isConnected
                    ? "voice:lab.states.connected"
                    : "voice:interactive.states.disconnected",
                )}
              </Tag>
            </div>

            <Button
              fullWidth
              variant={isConnected ? "danger" : "primary"}
              disabled={
                !isConnected && !usage.canGenerate("realtime_conversation")
              }
              onClick={toggleConnection}
            >
              {isConnected ? (
                <>
                  {" "}
                  <XCircle size={16} className="me-2" />
                  {t("voice:lab.common.disconnect")}
                </>
              ) : (
                <>
                  {" "}
                  <Radio size={16} className="me-2" />
                  {t("voice:lab.common.connectLiveVoice")}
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
            <Activity size={16} className="me-2" />
            {t("voice:lab.common.testConnection")}
          </Button>
        </div>
      </Card>

      <Card className="min-h-[400px] bg-surface-canvas border-border font-mono text-xs p-0 overflow-hidden flex flex-col">
        <div className="bg-surface-raised px-4 py-2 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal size={12} className="text-status-info-fg" />
            <span className="font-bold text-text-muted">
              {t("voice:lab.common.connectionEvents")}
            </span>
          </div>
          <span
            aria-live="polite"
            className="text-xs font-mono text-status-error-fg animate-pulse"
          >
            {status ? formatMessage(status) : null}
          </span>
        </div>
        <div className="p-4 h-32 overflow-y-auto space-y-1 text-action-primary-bg/80 border-b border-border">
          {logs.map((log, index) => (
            <div
              key={`${log.timestamp}-${index}`}
              className="break-all border-b border-border/10 pb-0.5 mb-0.5"
            >
              {`[${formatter.formatInstant(log.timestamp, {
                timeStyle: "medium",
              })}] `}
              {formatMessage(log.message)}
            </div>
          ))}
          <div ref={logsEndRef} />
        </div>

        {/* Transcript Area */}
        <div className="flex-1 flex flex-col min-h-0 bg-surface-card">
          <div className="bg-surface-raised px-4 py-2 border-b border-border flex items-center gap-2">
            <Radio size={12} className="text-status-error-fg" />
            <span className="font-bold text-text-muted">
              {t("voice:lab.common.liveTranscript")}
            </span>
          </div>
          <div className="p-4 overflow-y-auto space-y-4 flex-1">
            {transcript.length === 0 && (
              <div className="text-text-muted/30 italic text-center mt-10">
                {t("voice:lab.common.waitingForSpeech")}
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
