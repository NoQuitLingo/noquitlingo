import { Mic, MicOff, PlugZap, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  message as describeMessage,
  type MessageDescriptor,
  type MessageKey,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { BackChevronIcon } from "../../components/ui/DirectionalIcons";

import {
  createAppendAudioEvent,
  createCommitAudioEvent,
  floatTo16BitPcm,
  parseVoxtralRealtimeEvent,
  resampleLinear,
  type VoxtralRealtimeEvent,
  VOXTRAL_DEFAULT_MODEL,
  VOXTRAL_DEFAULT_WS_URL,
  VOXTRAL_TARGET_SAMPLE_RATE,
  VOXTRAL_WEB_AUDIO_BUFFER_SIZE,
} from "./voxtralRealtime";
import {
  getVoiceLabFailureDescriptor,
  reportVoiceLabFailure,
} from "../../components/VoiceLab/voiceLabFailure";

type ConnectionStatus =
  "idle" | "connecting" | "recording" | "stopping" | "error";

type LogDirection = "client" | "server" | "system";

interface LogEntry {
  id: number;
  at: number;
  direction: LogDirection;
  messageDescriptor: MessageDescriptor;
}

const STATUS_KEYS: Record<ConnectionStatus, MessageKey> = {
  idle: "diagnostics:voxtral.status.idle",
  connecting: "diagnostics:voxtral.status.connecting",
  recording: "diagnostics:voxtral.status.recording",
  stopping: "diagnostics:voxtral.status.stopping",
  error: "diagnostics:voxtral.status.error",
};

const DIRECTION_KEYS: Record<LogDirection, MessageKey> = {
  client: "diagnostics:voxtral.events.directions.client",
  server: "diagnostics:voxtral.events.directions.server",
  system: "diagnostics:voxtral.events.directions.system",
};

export default function VoxtralRealtimeDebugView() {
  const { formatMessage, formatter, t } = useI18n();
  const navigate = useNavigate();
  const [wsUrl, setWsUrl] = useState(VOXTRAL_DEFAULT_WS_URL);
  const [model, setModel] = useState(VOXTRAL_DEFAULT_MODEL);
  const [bearerToken, setBearerToken] = useState("");
  const [status, setStatus] = useState<ConnectionStatus>("idle");
  const [partialTranscript, setPartialTranscript] = useState("");
  const [finalTranscript, setFinalTranscript] = useState("");
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const responseTimeoutRef = useRef<number | null>(null);
  const logIdRef = useRef(0);
  const audioChunkCountRef = useRef(0);
  const partialTranscriptRef = useRef("");

  const addLog = (
    direction: LogDirection,
    messageDescriptor: MessageDescriptor,
  ) => {
    const entry: LogEntry = {
      id: logIdRef.current,
      at: Date.now(),
      direction,
      messageDescriptor,
    };
    logIdRef.current += 1;
    setLogs((current) => [entry, ...current].slice(0, 120));
  };

  const cleanup = useCallback(async () => {
    if (responseTimeoutRef.current !== null) {
      window.clearTimeout(responseTimeoutRef.current);
      responseTimeoutRef.current = null;
    }

    processorRef.current?.disconnect();
    sourceRef.current?.disconnect();
    processorRef.current = null;
    sourceRef.current = null;

    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;

    const audioContext = audioContextRef.current;
    audioContextRef.current = null;
    if (audioContext && audioContext.state !== "closed") {
      await audioContext.close().catch(() => undefined);
    }

    const ws = wsRef.current;
    wsRef.current = null;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.close(1000, "debug demo stopped");
    }
  }, []);

  const stopAudioCapture = useCallback(async () => {
    processorRef.current?.disconnect();
    sourceRef.current?.disconnect();
    processorRef.current = null;
    sourceRef.current = null;

    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;

    const audioContext = audioContextRef.current;
    audioContextRef.current = null;
    if (audioContext && audioContext.state !== "closed") {
      await audioContext.close().catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    return () => {
      void cleanup();
    };
  }, [cleanup]);

  const handleRealtimeEvent = (event: VoxtralRealtimeEvent) => {
    if (
      event.type === "transcription.delta" &&
      typeof event.delta === "string"
    ) {
      setPartialTranscript((current) => {
        const next = current + event.delta;
        partialTranscriptRef.current = next;
        return next;
      });
      return;
    }

    if (event.type === "transcription.done") {
      const text =
        typeof event.text === "string"
          ? event.text
          : partialTranscriptRef.current;
      if (text.trim()) {
        setFinalTranscript(
          (current) => `${current}${current ? "\n" : ""}${text}`,
        );
      }
      partialTranscriptRef.current = "";
      setPartialTranscript("");
      setStatus("idle");
      void cleanup();
      return;
    }

    if (event.type === "error") {
      reportVoiceLabFailure({ code: event.code }, "voice_lab.voxtral.stream");
      setStatus("error");
      addLog(
        "system",
        describeMessage("diagnostics:voxtral.logs.serviceError"),
      );
      void cleanup();
    }
  };

  const startRecording = async () => {
    if (status === "recording" || status === "connecting") {
      return;
    }

    setStatus("connecting");
    partialTranscriptRef.current = "";
    audioChunkCountRef.current = 0;
    setPartialTranscript("");
    addLog("system", describeMessage("diagnostics:voxtral.logs.connecting"));

    try {
      const protocols = bearerToken.trim()
        ? ["openai-insecure-api-key", bearerToken.trim()]
        : undefined;
      const ws = protocols
        ? new WebSocket(wsUrl, protocols)
        : new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onmessage = (messageEvent) => {
        const event = parseVoxtralRealtimeEvent(String(messageEvent.data));
        const eventLabel =
          event.type === "other" ? event.eventType : event.type;
        addLog(
          "server",
          describeMessage("diagnostics:voxtral.logs.received", {
            event: eventLabel,
          }),
        );
        handleRealtimeEvent(event);
      };

      ws.onerror = () => {
        setStatus("error");
        addLog(
          "system",
          describeMessage("diagnostics:voxtral.logs.interrupted"),
        );
      };

      ws.onclose = () => {
        addLog("system", describeMessage("diagnostics:voxtral.logs.closed"));
        setStatus((current) => (current === "stopping" ? "idle" : current));
      };

      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("WebSocket failed to open"));
      });

      const updateEvent = { type: "session.update", model };
      ws.send(JSON.stringify(updateEvent));
      addLog(
        "client",
        describeMessage("diagnostics:voxtral.logs.sessionSettingsSent"),
      );

      const primeCommitEvent = createCommitAudioEvent(false);
      ws.send(JSON.stringify(primeCommitEvent));
      addLog(
        "client",
        describeMessage("diagnostics:voxtral.logs.audioPrepared"),
      );

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      streamRef.current = stream;

      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(
        VOXTRAL_WEB_AUDIO_BUFFER_SIZE,
        1,
        1,
      );
      sourceRef.current = source;
      processorRef.current = processor;

      processor.onaudioprocess = (event) => {
        const socket = wsRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) {
          return;
        }
        const input = event.inputBuffer.getChannelData(0);
        const resampled = resampleLinear(
          input,
          audioContext.sampleRate,
          VOXTRAL_TARGET_SAMPLE_RATE,
        );
        const pcm = floatTo16BitPcm(resampled);
        socket.send(JSON.stringify(createAppendAudioEvent(pcm)));
        audioChunkCountRef.current += 1;
        if (
          audioChunkCountRef.current === 1 ||
          audioChunkCountRef.current % 100 === 0
        ) {
          addLog(
            "client",
            describeMessage("diagnostics:voxtral.logs.chunksSent", {
              count: formatter.formatNumber(audioChunkCountRef.current),
            }),
          );
        }
      };

      source.connect(processor);
      processor.connect(audioContext.destination);
      setStatus("recording");
      addLog(
        "system",
        describeMessage("diagnostics:voxtral.logs.recordingFormat", {
          sampleRate: formatter.formatNumber(audioContext.sampleRate),
        }),
      );
    } catch (error) {
      await cleanup();
      setStatus("error");
      addLog(
        "system",
        getVoiceLabFailureDescriptor(
          error,
          "voice_lab.voxtral.connect",
          describeMessage("voice:lab.failure.liveTranscriptionStart"),
        ),
      );
    }
  };

  const stopRecording = async () => {
    setStatus("stopping");
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      const commitEvent = createCommitAudioEvent(true);
      ws.send(JSON.stringify(commitEvent));
      addLog(
        "client",
        describeMessage("diagnostics:voxtral.logs.audioFinished"),
      );
    }
    await stopAudioCapture();
    addLog(
      "system",
      describeMessage("diagnostics:voxtral.logs.microphoneStopped"),
    );
    responseTimeoutRef.current = window.setTimeout(() => {
      addLog("system", describeMessage("diagnostics:voxtral.logs.timeout"));
      setStatus("idle");
      void cleanup();
    }, 15000);
  };

  const isBusy =
    status === "connecting" || status === "recording" || status === "stopping";

  return (
    <div className="min-h-screen bg-surface-canvas text-text-primary">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10 md:px-10">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <button
              type="button"
              aria-label={t("diagnostics:voxtral.back")}
              onClick={() => navigate("/debug")}
              className="flex h-10 w-10 items-center justify-center rounded-full border border-border bg-surface-card text-text-secondary transition hover:bg-surface-raisedHover hover:text-text-primary"
            >
              <BackChevronIcon className="h-5 w-5" />
            </button>
            <div>
              <p className="text-xs font-mono uppercase tracking-[0.3em] text-text-muted">
                {t("diagnostics:voxtral.eyebrow")}
              </p>
              <h1 className="text-3xl font-serif font-bold">
                {t("diagnostics:voxtral.title")}
              </h1>
            </div>
          </div>
          <div
            role={status === "error" ? "alert" : "status"}
            aria-live={status === "error" ? "assertive" : "polite"}
            className="rounded-full border border-border bg-surface-card px-4 py-2 text-sm font-mono uppercase text-text-secondary"
          >
            {t(STATUS_KEYS[status])}
          </div>
        </div>

        <section
          aria-busy={isBusy}
          className="grid gap-4 rounded-2xl border border-border bg-surface-card p-5 md:grid-cols-2"
        >
          <label className="space-y-2 text-sm font-medium text-text-secondary md:col-span-2">
            {t("diagnostics:voxtral.fields.websocketUrl")}
            <input
              value={wsUrl}
              onChange={(event) => setWsUrl(event.target.value)}
              disabled={isBusy}
              className="w-full rounded-xl border border-border bg-surface-canvas px-4 py-3 font-mono text-sm text-text-primary outline-none transition focus:border-action-primary-bg disabled:opacity-60"
            />
          </label>
          <label className="space-y-2 text-sm font-medium text-text-secondary">
            {t("diagnostics:voxtral.fields.model")}
            <input
              value={model}
              onChange={(event) => setModel(event.target.value)}
              disabled={isBusy}
              className="w-full rounded-xl border border-border bg-surface-canvas px-4 py-3 font-mono text-sm text-text-primary outline-none transition focus:border-action-primary-bg disabled:opacity-60"
            />
          </label>
          <label className="space-y-2 text-sm font-medium text-text-secondary">
            {t("diagnostics:voxtral.fields.token")}
            <input
              value={bearerToken}
              onChange={(event) => setBearerToken(event.target.value)}
              disabled={isBusy}
              type="password"
              placeholder={t("diagnostics:voxtral.fields.tokenPlaceholder")}
              className="w-full rounded-xl border border-border bg-surface-canvas px-4 py-3 font-mono text-sm text-text-primary outline-none transition focus:border-action-primary-bg disabled:opacity-60"
            />
          </label>
          <div className="flex flex-wrap gap-3 md:col-span-2">
            <button
              type="button"
              onClick={() => void startRecording()}
              disabled={isBusy || !wsUrl.trim() || !model.trim()}
              className="inline-flex items-center gap-2 rounded-xl bg-action-primary-bg px-5 py-3 font-semibold text-text-inverse transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Mic className="h-4 w-4" />
              {t("diagnostics:voxtral.actions.start")}
            </button>
            <button
              type="button"
              onClick={() => void stopRecording()}
              disabled={status !== "recording"}
              className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface-canvas px-5 py-3 font-semibold text-text-primary transition hover:bg-surface-raisedHover disabled:cursor-not-allowed disabled:opacity-50"
            >
              <MicOff className="h-4 w-4" />
              {t("diagnostics:voxtral.actions.stop")}
            </button>
            <button
              type="button"
              onClick={() => {
                partialTranscriptRef.current = "";
                setPartialTranscript("");
                setFinalTranscript("");
                setLogs([]);
              }}
              className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface-canvas px-5 py-3 font-semibold text-text-secondary transition hover:bg-surface-raisedHover hover:text-text-primary"
            >
              <Trash2 className="h-4 w-4" />
              {t("diagnostics:voxtral.actions.clear")}
            </button>
          </div>
        </section>

        <section className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-border bg-surface-card p-5">
            <div className="mb-3 flex items-center gap-2 text-sm font-mono uppercase tracking-[0.2em] text-text-muted">
              <PlugZap className="h-4 w-4" />{" "}
              {t("diagnostics:voxtral.transcript.partial")}
            </div>
            <div
              aria-live="polite"
              className="min-h-32 whitespace-pre-wrap rounded-xl bg-surface-canvas p-4 text-lg leading-8"
            >
              {partialTranscript ||
                t("diagnostics:voxtral.transcript.partialEmpty")}
            </div>
          </div>
          <div className="rounded-2xl border border-border bg-surface-card p-5">
            <div className="mb-3 text-sm font-mono uppercase tracking-[0.2em] text-text-muted">
              {t("diagnostics:voxtral.transcript.final")}
            </div>
            <div className="min-h-32 whitespace-pre-wrap rounded-xl bg-surface-canvas p-4 leading-7 text-text-primary">
              {finalTranscript ||
                t("diagnostics:voxtral.transcript.finalEmpty")}
            </div>
          </div>
        </section>

        <section className="rounded-2xl border border-border bg-surface-card p-5">
          <div className="mb-3 text-sm font-mono uppercase tracking-[0.2em] text-text-muted">
            {t("diagnostics:voxtral.events.title")}
          </div>
          <div
            aria-label={t("diagnostics:voxtral.events.a11y")}
            className="max-h-96 overflow-y-auto rounded-xl bg-surface-canvas p-4 font-mono text-xs leading-6"
          >
            {logs.length === 0 ? (
              <p className="text-text-muted">
                {t("diagnostics:voxtral.events.empty")}
              </p>
            ) : (
              logs.map((entry) => (
                <div
                  key={entry.id}
                  className="border-b border-border/50 py-2 last:border-0"
                >
                  <span className="text-text-muted">
                    [
                    {formatter.formatInstant(entry.at, {
                      timeStyle: "medium",
                    })}
                    ]
                  </span>{" "}
                  <span className="text-action-primary-bg">
                    {t(DIRECTION_KEYS[entry.direction])}
                  </span>{" "}
                  <span className="break-all text-text-secondary">
                    {formatMessage(entry.messageDescriptor)}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
