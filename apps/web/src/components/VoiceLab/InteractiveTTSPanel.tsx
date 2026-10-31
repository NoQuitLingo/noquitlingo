import { useEffect, useId, useRef, useState } from "react";
import { Radio, Square, Volume2, XCircle } from "lucide-react";
import {
  message as describeMessage,
  type MessageDescriptor,
  type MessageKey,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useUsageCapabilities } from "@lumoralingo/shared";

import {
  fetchInteractiveTTSProfiles,
  InteractiveTTSClient,
  type InteractiveTTSClientCallbacks,
  type InteractiveTTSProfileCatalog,
} from "../../api/interactive-tts";
import {
  Pcm16StreamPlayer,
  type InteractivePcmPlayer,
} from "../../api/interactive-tts-audio";
import { Button, Card, Select, Tag } from "../ui";
import {
  getVoiceLabFailureDescriptor,
  reportVoiceLabFailure,
} from "./voiceLabFailure";

type PanelPhase =
  | "loading"
  | "disabled"
  | "disconnected"
  | "connecting"
  | "ready"
  | "streaming"
  | "finalizing"
  | "interrupting"
  | "error";

interface InteractiveTTSPanelProps {
  loadProfiles?: () => Promise<InteractiveTTSProfileCatalog>;
  createClient?: (
    callbacks: InteractiveTTSClientCallbacks,
  ) => InteractiveTTSClient;
  createPlayer?: () => InteractivePcmPlayer;
  chunkDelayMs?: number;
}

const DEFAULT_TEXT =
  "The first part of the answer arrives now, followed by the rest while speech is already playing.";

const PHASE_LABELS: Record<PanelPhase, MessageKey> = {
  loading: "voice:lab.interactiveWeb.phases.loading",
  disabled: "voice:lab.interactiveWeb.phases.disabled",
  disconnected: "voice:lab.interactiveWeb.phases.disconnected",
  connecting: "voice:lab.interactiveWeb.phases.connecting",
  ready: "voice:lab.interactiveWeb.phases.ready",
  streaming: "voice:lab.interactiveWeb.phases.streaming",
  finalizing: "voice:lab.interactiveWeb.phases.finalizing",
  interrupting: "voice:lab.interactiveWeb.phases.interrupting",
  error: "voice:lab.interactiveWeb.phases.error",
};

function splitInteractiveText(text: string, maxChunkBytes = 48): string[] {
  const encoder = new TextEncoder();
  const chunks: string[] = [];
  let current = "";
  for (const character of text) {
    const candidate = current + character;
    if (current && encoder.encode(candidate).byteLength > maxChunkBytes) {
      chunks.push(current);
      current = character;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export default function InteractiveTTSPanel({
  loadProfiles = fetchInteractiveTTSProfiles,
  createClient = (callbacks) => new InteractiveTTSClient(callbacks),
  createPlayer = () => new Pcm16StreamPlayer(),
  chunkDelayMs = 140,
}: InteractiveTTSPanelProps) {
  const { formatMessage, formatter, t } = useI18n();
  const usage = useUsageCapabilities();
  const [catalog, setCatalog] = useState<InteractiveTTSProfileCatalog | null>(
    null,
  );
  const [profileId, setProfileId] = useState("");
  const [text, setText] = useState(DEFAULT_TEXT);
  const [phase, setPhase] = useState<PanelPhase>("loading");
  const [statusMessage, setStatusMessage] = useState<MessageDescriptor>(() =>
    describeMessage("voice:lab.interactiveWeb.status.loadingProfiles"),
  );
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [chunksSent, setChunksSent] = useState(0);
  const [audioBytes, setAudioBytes] = useState(0);
  const [profileReloadVersion, setProfileReloadVersion] = useState(0);
  const clientRef = useRef<InteractiveTTSClient | null>(null);
  const playerRef = useRef<InteractivePcmPlayer | null>(null);
  const streamGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const textId = useId();

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    void loadProfiles()
      .then((nextCatalog) => {
        if (cancelled) return;
        setCatalog(nextCatalog);
        const defaultProfile =
          nextCatalog.default_profile_id ?? nextCatalog.profiles[0]?.id ?? "";
        setProfileId(defaultProfile);
        if (!defaultProfile) {
          setPhase("disabled");
          setStatusMessage(
            describeMessage("voice:lab.interactiveWeb.status.unavailable"),
          );
        } else {
          setPhase("disconnected");
          setStatusMessage(
            describeMessage("voice:lab.interactiveWeb.status.ready"),
          );
        }
      })
      .catch((profileError) => {
        if (cancelled) return;
        setPhase("error");
        setError(
          getVoiceLabFailureDescriptor(
            profileError,
            "voice_lab.interactive_tts.profiles_load",
            describeMessage("voice:lab.failure.profilesLoad"),
          ),
        );
        setStatusMessage(
          describeMessage("voice:lab.interactiveWeb.status.voicesUnavailable"),
        );
      });

    return () => {
      cancelled = true;
      mountedRef.current = false;
      streamGenerationRef.current += 1;
      clientRef.current?.disconnect();
      clientRef.current = null;
      void playerRef.current?.close().catch((closeError) => {
        reportVoiceLabFailure(
          closeError,
          "voice_lab.interactive_tts.player_close",
        );
      });
      playerRef.current = null;
    };
  }, [loadProfiles, profileReloadVersion]);

  const getPlayer = () => {
    if (!playerRef.current) playerRef.current = createPlayer();
    return playerRef.current;
  };

  const connect = async () => {
    if (
      !usage.canGenerate("interactive_speech") ||
      !profileId ||
      clientRef.current
    )
      return;
    setError(null);
    setPhase("connecting");
    setStatusMessage(
      describeMessage("voice:lab.interactiveWeb.status.opening"),
    );
    const player = getPlayer();
    try {
      await player.resume();
      const callbacks: InteractiveTTSClientCallbacks = {
        onAudioChunk: (chunk) => {
          player.enqueue(chunk);
          if (mountedRef.current) {
            setAudioBytes((previous) => previous + chunk.byteLength);
          }
        },
        onPlaybackReset: () => player.stop(),
        onError: (event) => {
          if (!mountedRef.current) return;
          usage.reportFailure("interactive_speech", event);
          const message = getVoiceLabFailureDescriptor(
            event,
            "voice_lab.interactive_tts.stream",
            describeMessage("voice:lab.failure.interactiveInterrupted"),
          );
          setError(message);
          setStatusMessage(message);
        },
        onUtteranceStarted: () => {
          if (mountedRef.current) {
            setStatusMessage(
              describeMessage("voice:lab.interactiveWeb.status.speechStarting"),
            );
          }
        },
        onUtteranceDone: () => {
          streamGenerationRef.current += 1;
          if (!mountedRef.current) return;
          setPhase("ready");
          setStatusMessage(
            describeMessage("voice:lab.interactiveWeb.status.speechComplete"),
          );
        },
        onDisconnect: () => {
          if (!mountedRef.current) return;
          clientRef.current = null;
          setPhase("disconnected");
          setStatusMessage(
            describeMessage("voice:lab.interactiveWeb.status.disconnected"),
          );
        },
      };
      const client = createClient(callbacks);
      clientRef.current = client;
      await client.connect(profileId);
      if (!mountedRef.current || clientRef.current !== client) return;
      setPhase("ready");
      setStatusMessage(
        describeMessage("voice:lab.interactiveWeb.status.connected"),
      );
    } catch (cause) {
      usage.reportFailure("interactive_speech", cause);
      clientRef.current?.disconnect();
      clientRef.current = null;
      if (!mountedRef.current) return;
      setPhase("error");
      setError(
        getVoiceLabFailureDescriptor(
          cause,
          "voice_lab.interactive_tts.connect",
          describeMessage("voice:lab.failure.interactiveConnect"),
        ),
      );
      setStatusMessage(
        describeMessage("voice:lab.interactiveWeb.status.connectionFailed"),
      );
    }
  };

  const disconnect = async () => {
    streamGenerationRef.current += 1;
    const client = clientRef.current;
    clientRef.current = null;
    if (client) {
      try {
        await client.close();
      } catch (closeError) {
        reportVoiceLabFailure(
          closeError,
          "voice_lab.interactive_tts.disconnect",
        );
      }
    }
    if (!mountedRef.current) return;
    setPhase("disconnected");
    setStatusMessage(
      describeMessage("voice:lab.interactiveWeb.status.disconnected"),
    );
  };

  const streamText = async () => {
    const client = clientRef.current;
    const speakableText = text.trim();
    if (
      !usage.canGenerate("interactive_speech") ||
      !client ||
      phase !== "ready" ||
      !speakableText
    )
      return;

    const generation = streamGenerationRef.current + 1;
    streamGenerationRef.current = generation;
    setError(null);
    setChunksSent(0);
    setAudioBytes(0);
    setPhase("streaming");
    setStatusMessage(
      describeMessage("voice:lab.interactiveWeb.status.startingSpeech"),
    );
    try {
      await getPlayer().resume();
      const utteranceId = client.startUtterance("en-US");
      const chunks = splitInteractiveText(speakableText);
      for (const chunk of chunks) {
        if (streamGenerationRef.current !== generation) return;
        client.appendText(utteranceId, chunk);
        setChunksSent((previous) => previous + 1);
        await new Promise((resolve) => setTimeout(resolve, chunkDelayMs));
      }
      if (streamGenerationRef.current !== generation) return;
      client.endText(utteranceId);
      setPhase("finalizing");
      setStatusMessage(
        describeMessage("voice:lab.interactiveWeb.status.finishingAudio"),
      );
    } catch (cause) {
      streamGenerationRef.current += 1;
      client.disconnect();
      if (clientRef.current === client) clientRef.current = null;
      if (!mountedRef.current) return;
      setPhase("error");
      setError(
        getVoiceLabFailureDescriptor(
          cause,
          "voice_lab.interactive_tts.speak",
          describeMessage("voice:lab.failure.interactiveGenerate"),
        ),
      );
      setStatusMessage(
        describeMessage("voice:lab.interactiveWeb.status.speechStopped"),
      );
    }
  };

  const interrupt = () => {
    streamGenerationRef.current += 1;
    clientRef.current?.interrupt("voice_lab_interrupt");
    setPhase("interrupting");
    setStatusMessage(
      describeMessage("voice:lab.interactiveWeb.status.stoppingPlayback"),
    );
  };

  const isConnected = [
    "ready",
    "streaming",
    "finalizing",
    "interrupting",
  ].includes(phase);
  const canStream = phase === "ready" && Boolean(text.trim());
  const canInterrupt = ["streaming", "finalizing"].includes(phase);
  const statusColor =
    phase === "ready"
      ? "green"
      : phase === "error"
        ? "pink"
        : phase === "connecting" || phase === "interrupting"
          ? "amber"
          : "gray";

  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
      <Card title={t("voice:lab.interactiveWeb.sessionTitle")}>
        <div className="space-y-5">
          <p className="text-xs text-text-muted">
            {t("voice:lab.interactiveWeb.description")}
          </p>

          <Select
            label={t("voice:lab.common.voiceProfile")}
            aria-label={t("voice:lab.common.voiceProfile")}
            value={profileId}
            onChange={(event) => setProfileId(event.target.value)}
            disabled={
              !usage.canGenerate("interactive_speech") ||
              phase !== "disconnected" ||
              !catalog?.profiles.length
            }
            options={(catalog?.profiles ?? []).map((profile) => ({
              value: profile.id,
              label: t("voice:interactive.profileA11y", {
                profile: profile.display_name,
                voice: profile.voice_display_name,
              }),
            }))}
          />

          <div className="flex items-center justify-between rounded-xl border border-border bg-surface-raised p-3">
            <span className="font-mono text-xs uppercase text-text-muted">
              {t("voice:lab.common.status")}
            </span>
            <Tag color={statusColor}>{t(PHASE_LABELS[phase])}</Tag>
          </div>

          {isConnected ? (
            <Button
              fullWidth
              variant="danger"
              onClick={() => void disconnect()}
            >
              <XCircle size={16} className="me-2" />
              {t("voice:lab.common.disconnect")}
            </Button>
          ) : (
            <Button
              fullWidth
              variant="primary"
              onClick={() => void connect()}
              isLoading={phase === "connecting"}
              disabled={
                !profileId || phase === "loading" || phase === "disabled"
              }
            >
              <Radio size={16} className="me-2" />
              {t("voice:lab.common.connectVoice")}
            </Button>
          )}
        </div>
      </Card>

      <Card
        title={t("voice:lab.interactiveWeb.streamingTitle")}
        className="min-h-[320px]"
      >
        <div className="flex h-full flex-col gap-4">
          <div className="space-y-1">
            <label
              htmlFor={textId}
              className="font-mono text-xs font-bold uppercase text-text-muted"
            >
              {t("voice:lab.interactiveWeb.speakableText")}
            </label>
            <textarea
              id={textId}
              rows={6}
              value={text}
              onChange={(event) => setText(event.target.value)}
              disabled={phase === "streaming" || phase === "finalizing"}
              className="w-full resize-none rounded-xl border border-border bg-surface-canvas px-4 py-3 font-serif text-sm leading-relaxed text-text-primary focus:border-status-info-fg focus:outline-none disabled:opacity-60"
            />
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs text-text-muted">
            <span>
              {t("voice:lab.interactiveWeb.textPartsSent", {
                count: formatter.formatNumber(chunksSent),
              })}
            </span>
            <span>
              {t("voice:lab.interactiveWeb.audioReceived", {
                status: t(
                  audioBytes > 0
                    ? "voice:lab.common.yes"
                    : "voice:lab.common.waiting",
                ),
              })}
            </span>
          </div>

          <div className="flex gap-2">
            <Button
              className="flex-1"
              variant="primary"
              onClick={() => void streamText()}
              disabled={!canStream || !usage.canGenerate("interactive_speech")}
            >
              <Volume2 size={16} className="me-2" />
              {t("voice:lab.interactiveWeb.streamAndSpeak")}
            </Button>
            <Button
              variant="danger"
              onClick={interrupt}
              disabled={!canInterrupt}
            >
              <Square size={15} className="me-2" />
              {t("voice:lab.interactiveWeb.interrupt")}
            </Button>
          </div>

          <p aria-live="polite" className="font-mono text-xs text-text-muted">
            {formatMessage(statusMessage)}
          </p>
          {error && (
            <div role="alert" className="text-xs text-status-error-fg">
              <p>{formatMessage(error)}</p>
              {!catalog ? (
                <button
                  type="button"
                  className="mt-2 font-semibold underline underline-offset-2"
                  onClick={() =>
                    setProfileReloadVersion((version) => version + 1)
                  }
                >
                  {t("voice:lab.common.reloadVoices")}
                </button>
              ) : null}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
