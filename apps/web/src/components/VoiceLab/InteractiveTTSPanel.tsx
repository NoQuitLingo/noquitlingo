import { useEffect, useId, useRef, useState } from "react";
import { Radio, Square, Volume2, XCircle } from "lucide-react";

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
  getVoiceLabFailureMessage,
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
  const [catalog, setCatalog] = useState<InteractiveTTSProfileCatalog | null>(
    null,
  );
  const [profileId, setProfileId] = useState("");
  const [text, setText] = useState(DEFAULT_TEXT);
  const [phase, setPhase] = useState<PanelPhase>("loading");
  const [statusMessage, setStatusMessage] = useState("Loading profiles...");
  const [error, setError] = useState<string | null>(null);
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
            "Interactive speech isn't available with the current server.",
          );
        } else {
          setPhase("disconnected");
          setStatusMessage("Ready to connect.");
        }
      })
      .catch((profileError) => {
        if (cancelled) return;
        setPhase("error");
        setError(
          getVoiceLabFailureMessage(
            profileError,
            "voice_lab.interactive_tts.profiles_load",
            "Available voices couldn't be loaded. Check your connection and try again.",
          ),
        );
        setStatusMessage("Available voices couldn't be loaded.");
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
    if (!profileId || clientRef.current) return;
    setError(null);
    setPhase("connecting");
    setStatusMessage("Opening a secure voice session…");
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
          const message = getVoiceLabFailureMessage(
            event,
            "voice_lab.interactive_tts.stream",
            "Speech was interrupted. Disconnect and try again.",
          );
          setError(message);
          setStatusMessage(message);
        },
        onUtteranceStarted: () => {
          if (mountedRef.current) setStatusMessage("Speech is starting…");
        },
        onUtteranceDone: () => {
          streamGenerationRef.current += 1;
          if (!mountedRef.current) return;
          setPhase("ready");
          setStatusMessage("Speech complete.");
        },
        onDisconnect: () => {
          if (!mountedRef.current) return;
          clientRef.current = null;
          setPhase("disconnected");
          setStatusMessage("Disconnected.");
        },
      };
      const client = createClient(callbacks);
      clientRef.current = client;
      await client.connect(profileId);
      if (!mountedRef.current || clientRef.current !== client) return;
      setPhase("ready");
      setStatusMessage("Connected. Ready to speak.");
    } catch (cause) {
      clientRef.current?.disconnect();
      clientRef.current = null;
      if (!mountedRef.current) return;
      setPhase("error");
      setError(
        getVoiceLabFailureMessage(
          cause,
          "voice_lab.interactive_tts.connect",
          "The voice session couldn't connect. Check your connection and try again.",
        ),
      );
      setStatusMessage("The voice session couldn't connect.");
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
    setStatusMessage("Disconnected.");
  };

  const streamText = async () => {
    const client = clientRef.current;
    const speakableText = text.trim();
    if (!client || phase !== "ready" || !speakableText) return;

    const generation = streamGenerationRef.current + 1;
    streamGenerationRef.current = generation;
    setError(null);
    setChunksSent(0);
    setAudioBytes(0);
    setPhase("streaming");
    setStatusMessage("Starting speech…");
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
      setStatusMessage("Finishing the audio…");
    } catch (cause) {
      streamGenerationRef.current += 1;
      client.disconnect();
      if (clientRef.current === client) clientRef.current = null;
      if (!mountedRef.current) return;
      setPhase("error");
      setError(
        getVoiceLabFailureMessage(
          cause,
          "voice_lab.interactive_tts.speak",
          "Speech couldn't be generated. Reconnect and try again.",
        ),
      );
      setStatusMessage("Speech stopped and the session disconnected.");
    }
  };

  const interrupt = () => {
    streamGenerationRef.current += 1;
    clientRef.current?.interrupt("voice_lab_interrupt");
    setPhase("interrupting");
    setStatusMessage("Stopping playback…");
  };

  const isConnected = [
    "ready",
    "streaming",
    "finalizing",
    "interrupting",
  ].includes(phase);
  const canStream = phase === "ready" && Boolean(text.trim());
  const canInterrupt = ["streaming", "finalizing"].includes(phase);
  const phaseLabel: Record<PanelPhase, string> = {
    loading: "Loading voices",
    disabled: "Unavailable",
    disconnected: "Not connected",
    connecting: "Connecting",
    ready: "Ready",
    streaming: "Speaking",
    finalizing: "Finishing",
    interrupting: "Stopping",
    error: "Needs attention",
  };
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
      <Card title="Interactive speech session">
        <div className="space-y-5">
          <p className="text-xs text-text-muted">
            Speech can begin while a longer response is still arriving, so you
            hear the first words sooner.
          </p>

          <Select
            label="Voice profile"
            aria-label="Voice profile"
            value={profileId}
            onChange={(event) => setProfileId(event.target.value)}
            disabled={phase !== "disconnected" || !catalog?.profiles.length}
            options={(catalog?.profiles ?? []).map((profile) => ({
              value: profile.id,
              label: `${profile.display_name} — ${profile.voice_display_name}`,
            }))}
          />

          <div className="flex items-center justify-between rounded-xl border border-border bg-surface-raised p-3">
            <span className="font-mono text-xs uppercase text-text-muted">
              Status
            </span>
            <Tag color={statusColor}>{phaseLabel[phase]}</Tag>
          </div>

          {isConnected ? (
            <Button
              fullWidth
              variant="danger"
              onClick={() => void disconnect()}
            >
              <XCircle size={16} className="mr-2" /> Disconnect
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
              <Radio size={16} className="mr-2" /> Connect voice
            </Button>
          )}
        </div>
      </Card>

      <Card title="Streaming speech" className="min-h-[320px]">
        <div className="flex h-full flex-col gap-4">
          <div className="space-y-1">
            <label
              htmlFor={textId}
              className="font-mono text-xs font-bold uppercase text-text-muted"
            >
              Speakable text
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
            <span>Text parts sent: {chunksSent}</span>
            <span>Audio received: {audioBytes > 0 ? "Yes" : "Waiting"}</span>
          </div>

          <div className="flex gap-2">
            <Button
              className="flex-1"
              variant="primary"
              onClick={() => void streamText()}
              disabled={!canStream}
            >
              <Volume2 size={16} className="mr-2" /> Stream & Speak
            </Button>
            <Button
              variant="danger"
              onClick={interrupt}
              disabled={!canInterrupt}
            >
              <Square size={15} className="mr-2" /> Interrupt
            </Button>
          </div>

          <p aria-live="polite" className="font-mono text-xs text-text-muted">
            {statusMessage}
          </p>
          {error && (
            <div role="alert" className="text-xs text-status-error-fg">
              <p>{error}</p>
              {!catalog ? (
                <button
                  type="button"
                  className="mt-2 font-semibold underline underline-offset-2"
                  onClick={() =>
                    setProfileReloadVersion((version) => version + 1)
                  }
                >
                  Reload voices
                </button>
              ) : null}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
