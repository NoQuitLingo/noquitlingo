import { Pause, Play, Radio, Unplug } from "lucide-react-native";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  fetchInteractiveTTSProfiles,
  InteractiveTTSClient,
  type InteractiveTTSConnectionState,
  type InteractiveTTSProfile,
} from "../../../services/voice/InteractiveTTSClient";
import type { RealtimeVoiceAudioSession } from "../../../services/voice/RealtimeVoiceAudioSession";
import {
  createVoiceLabAudioSession,
  type VoiceLabAudioEngine,
  VOICE_LAB_AUDIO_ENGINES,
} from "../../../services/voice/createVoiceLabAudioSession";
import { colorTokens, rgbaToken } from "../../../styles";

const DEFAULT_TEXT =
  "Welcome to interactive speech synthesis. This sentence is sent incrementally so you can test low-latency playback and interruption.";

interface MobileInteractiveTTSPanelProps {
  disabled?: boolean;
  onConnectionStateChange?: (state: InteractiveTTSConnectionState) => void;
}

export default function MobileInteractiveTTSPanel({
  disabled = false,
  onConnectionStateChange,
}: MobileInteractiveTTSPanelProps = {}) {
  const [profiles, setProfiles] = useState<InteractiveTTSProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(
    null,
  );
  const [text, setText] = useState(DEFAULT_TEXT);
  const [connectionState, setConnectionState] =
    useState<InteractiveTTSConnectionState>("disconnected");
  const [utteranceActive, setUtteranceActive] = useState(false);
  const [status, setStatus] = useState("Load a profile, then connect.");
  const [error, setError] = useState<string | null>(null);
  const [audioBytes, setAudioBytes] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loadingProfiles, setLoadingProfiles] = useState(true);
  const [audioEngine, setAudioEngine] =
    useState<VoiceLabAudioEngine>("expo-wav");
  const clientRef = useRef<InteractiveTTSClient | null>(null);
  const playerRef = useRef<RealtimeVoiceAudioSession | null>(null);
  const streamGenerationRef = useRef(0);
  const connectionGenerationRef = useRef(0);
  const connectInFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    let cancelled = false;
    mountedRef.current = true;
    void fetchInteractiveTTSProfiles()
      .then((catalog) => {
        if (cancelled) return;
        setProfiles(catalog.profiles);
        setSelectedProfileId(
          catalog.default_profile_id ?? catalog.profiles[0]?.id ?? null,
        );
        setStatus(
          catalog.profiles.length
            ? "Ready to connect."
            : "No interactive speech profiles are configured.",
        );
      })
      .catch((cause) => {
        if (cancelled) return;
        setError(readError(cause));
        setStatus("Profile discovery failed.");
      })
      .finally(() => {
        if (!cancelled) setLoadingProfiles(false);
      });
    return () => {
      cancelled = true;
      mountedRef.current = false;
      streamGenerationRef.current += 1;
      connectionGenerationRef.current += 1;
      connectInFlightRef.current = false;
      const client = clientRef.current;
      const player = playerRef.current;
      clientRef.current = null;
      playerRef.current = null;
      client?.disconnect();
      void player?.close();
    };
  }, []);

  useEffect(() => {
    onConnectionStateChange?.(connectionState);
  }, [connectionState, onConnectionStateChange]);

  const selectedProfile = useMemo(
    () => profiles.find((profile) => profile.id === selectedProfileId) ?? null,
    [profiles, selectedProfileId],
  );
  const connected = connectionState === "ready";

  const connect = async () => {
    if (
      disabled ||
      connectionState !== "disconnected" ||
      connectInFlightRef.current ||
      !selectedProfileId
    ) {
      return;
    }
    connectInFlightRef.current = true;
    const generation = connectionGenerationRef.current + 1;
    connectionGenerationRef.current = generation;
    setConnectionState("connecting");
    setError(null);
    setAudioBytes(0);
    setStatus("Connecting to interactive speech synthesis…");

    const player = createVoiceLabAudioSession(audioEngine, {
      onError: (cause) => {
        if (!mountedRef.current) return;
        setError(cause.message);
        setStatus("Audio playback failed.");
      },
      onPlaybackChange: (nextPlaying) => {
        if (mountedRef.current) setPlaying(nextPlaying);
      },
    });
    const client = new InteractiveTTSClient({
      onAudioChunk: (chunk) => {
        if (mountedRef.current) {
          setAudioBytes((current) => current + chunk.byteLength);
        }
        player.enqueueOutput(chunk);
      },
      onError: (event) => {
        if (!mountedRef.current) return;
        setError(event.message);
        setStatus(`Protocol error: ${event.code}`);
      },
      onPlaybackReset: () => player.clearOutput(),
      onStateChange: (state) => {
        if (mountedRef.current) setConnectionState(state);
      },
      onUtteranceStarted: () => {
        if (mountedRef.current) setStatus("Receiving PCM audio…");
      },
      onUtteranceDone: (event) => {
        if (!mountedRef.current) return;
        if (event.status === "completed") player.finishOutput();
        setUtteranceActive(false);
        setStatus(
          event.status === "completed"
            ? "Utterance complete. Connection remains reusable."
            : `Utterance ${event.status}. Connection remains reusable.`,
        );
      },
      onDisconnect: () => {
        connectInFlightRef.current = false;
        if (clientRef.current === client) {
          clientRef.current = null;
          playerRef.current = null;
          void player.close();
        }
        if (mountedRef.current) {
          setUtteranceActive(false);
          setStatus("Disconnected.");
        }
      },
    });
    playerRef.current = player;
    clientRef.current = client;

    try {
      await player.prepare();
      if (
        !mountedRef.current ||
        connectionGenerationRef.current !== generation
      ) {
        client.disconnect();
        void player.close();
        return;
      }
      const ready = await client.connect(selectedProfileId);
      if (
        clientRef.current !== client ||
        !mountedRef.current ||
        connectionGenerationRef.current !== generation
      ) {
        client.disconnect();
        void player.close();
        return;
      }
      connectInFlightRef.current = false;
      setStatus(`Connected with ${ready.profile_id} via ${audioEngine}.`);
    } catch (cause) {
      client.disconnect();
      void player.close();
      if (clientRef.current === client) clientRef.current = null;
      if (playerRef.current === player) playerRef.current = null;
      connectInFlightRef.current = false;
      if (
        mountedRef.current &&
        connectionGenerationRef.current === generation
      ) {
        setConnectionState("disconnected");
        setError(readError(cause));
        setStatus("Connection failed.");
      }
    }
  };

  const streamText = async () => {
    const client = clientRef.current;
    if (!client || !connected || utteranceActive || !text.trim()) return;
    const generation = streamGenerationRef.current + 1;
    streamGenerationRef.current = generation;
    setError(null);
    setAudioBytes(0);
    setUtteranceActive(true);
    setStatus("Streaming text chunks…");
    playerRef.current?.clearOutput();

    try {
      const utteranceId = client.startUtterance(
        selectedProfile?.locale ?? "en-US",
      );
      for (const chunk of chunkText(text.trim())) {
        if (streamGenerationRef.current !== generation) return;
        client.appendText(utteranceId, chunk);
        await delay(90);
      }
      if (streamGenerationRef.current === generation) {
        client.endText(utteranceId);
        setStatus("Text complete; waiting for final audio…");
      }
    } catch (cause) {
      if (streamGenerationRef.current !== generation) return;
      setUtteranceActive(false);
      setError(readError(cause));
      setStatus("Utterance failed.");
    }
  };

  const interrupt = () => {
    streamGenerationRef.current += 1;
    clientRef.current?.interrupt("mobile_voice_lab");
    setStatus("Interrupt requested; stale playback cleared.");
  };

  const disconnect = async () => {
    streamGenerationRef.current += 1;
    connectionGenerationRef.current += 1;
    connectInFlightRef.current = false;
    setUtteranceActive(false);
    const client = clientRef.current;
    const player = playerRef.current;
    clientRef.current = null;
    playerRef.current = null;
    try {
      await client?.close();
    } finally {
      await player?.close();
      if (mountedRef.current) {
        setConnectionState("disconnected");
        setStatus("Disconnected.");
      }
    }
  };

  return (
    <View style={styles.card} testID="mobile-interactive-tts-panel">
      <View style={styles.headingRow}>
        <Radio size={18} color={colorTokens.status.info} />
        <View style={styles.headingCopy}>
          <Text style={styles.heading}>Interactive TTS V1</Text>
          <Text style={styles.caption}>
            Incremental text · PCM16 mono 24 kHz · interrupt · reuse
          </Text>
        </View>
        <StateBadge state={connectionState} />
      </View>

      <Text style={styles.label}>Voice Lab playback engine</Text>
      <View style={styles.engineRow}>
        {VOICE_LAB_AUDIO_ENGINES.map((engine) => {
          const selected = engine.id === audioEngine;
          return (
            <Pressable
              accessibilityLabel={`Use ${engine.label} playback`}
              accessibilityRole="button"
              accessibilityState={{
                selected,
                disabled: connectionState !== "disconnected" || disabled,
              }}
              disabled={connectionState !== "disconnected" || disabled}
              key={engine.id}
              onPress={() => setAudioEngine(engine.id)}
              style={[
                styles.engineChoice,
                selected && styles.engineChoiceSelected,
              ]}
              testID={`interactive-tts-engine-${engine.id}`}
            >
              <Text
                style={[
                  styles.engineName,
                  selected && styles.engineNameSelected,
                ]}
              >
                {engine.label}
              </Text>
              <Text style={styles.engineDetail}>{engine.detail}</Text>
            </Pressable>
          );
        })}
      </View>

      <Text style={styles.label}>Backend profile</Text>
      {loadingProfiles ? (
        <ActivityIndicator color={colorTokens.status.info} />
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.profileRow}
        >
          {profiles.map((profile) => {
            const selected = profile.id === selectedProfileId;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{
                  selected,
                  disabled: connected || disabled,
                }}
                disabled={connected || disabled}
                key={profile.id}
                onPress={() => setSelectedProfileId(profile.id)}
                style={[
                  styles.profileChip,
                  selected && styles.profileChipSelected,
                ]}
              >
                <Text
                  style={[
                    styles.profileName,
                    selected && styles.profileNameSelected,
                  ]}
                >
                  {profile.display_name}
                </Text>
                <Text style={styles.profileVoice}>
                  {profile.voice_display_name}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      <Text style={styles.label}>Text stream</Text>
      <TextInput
        accessibilityLabel="Interactive TTS text"
        editable={!utteranceActive}
        multiline
        onChangeText={setText}
        style={styles.textInput}
        value={text}
      />

      <View style={styles.buttonRow}>
        {!connected ? (
          <ActionButton
            disabled={
              disabled ||
              connectionState !== "disconnected" ||
              !selectedProfileId
            }
            icon={
              connectionState === "connecting" ? (
                <ActivityIndicator
                  size="small"
                  color={colorTokens.text.inverse}
                />
              ) : (
                <Radio size={16} color={colorTokens.text.inverse} />
              )
            }
            label="Connect"
            onPress={() => void connect()}
            primary
            testID="interactive-tts-connect"
          />
        ) : (
          <ActionButton
            icon={<Unplug size={16} color={colorTokens.text.primary} />}
            label="Disconnect"
            onPress={() => void disconnect()}
          />
        )}
        <ActionButton
          disabled={disabled || !connected || utteranceActive || !text.trim()}
          icon={<Play size={16} color={colorTokens.text.inverse} />}
          label="Stream text"
          onPress={() => void streamText()}
          primary
          testID="interactive-tts-stream"
        />
        <ActionButton
          disabled={disabled || !utteranceActive}
          icon={<Pause size={16} color={colorTokens.status.error} />}
          label="Interrupt"
          onPress={interrupt}
          destructive
          testID="interactive-tts-interrupt"
        />
      </View>

      <View style={styles.statusRow}>
        <Text accessibilityLiveRegion="polite" style={styles.status}>
          {status}
        </Text>
        <Text style={styles.metric}>
          {audioEngine} · {Math.round(audioBytes / 1_024)} KiB
          {playing ? " · playing" : ""}
        </Text>
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

function StateBadge({ state }: { state: InteractiveTTSConnectionState }) {
  return (
    <View style={[styles.badge, state === "ready" && styles.badgeReady]}>
      <Text style={styles.badgeText}>{state}</Text>
    </View>
  );
}

function ActionButton({
  disabled = false,
  destructive = false,
  icon,
  label,
  onPress,
  primary = false,
  testID,
}: {
  disabled?: boolean;
  destructive?: boolean;
  icon: React.ReactNode;
  label: string;
  onPress: () => void;
  primary?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        primary && styles.buttonPrimary,
        destructive && styles.buttonDestructive,
        disabled && styles.buttonDisabled,
      ]}
      testID={testID}
    >
      {icon}
      <Text
        style={[
          styles.buttonText,
          primary && styles.buttonTextPrimary,
          destructive && styles.buttonTextDestructive,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function chunkText(value: string, wordsPerChunk = 3): string[] {
  const words = value.match(/\S+\s*/g) ?? [];
  const chunks: string[] = [];
  for (let index = 0; index < words.length; index += wordsPerChunk) {
    chunks.push(words.slice(index, index + wordsPerChunk).join(""));
  }
  return chunks;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function readError(error: unknown): string {
  return error instanceof Error ? error.message : "Voice operation failed.";
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colorTokens.surface.card,
    borderColor: colorTokens.border.default,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 16,
    padding: 16,
  },
  headingRow: { alignItems: "center", flexDirection: "row", marginBottom: 16 },
  headingCopy: { flex: 1, marginLeft: 10 },
  heading: { color: colorTokens.text.primary, fontSize: 16, fontWeight: "700" },
  caption: { color: colorTokens.text.muted, fontSize: 11, marginTop: 2 },
  label: {
    color: colorTokens.text.secondary,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.5,
    marginBottom: 7,
    marginTop: 4,
    textTransform: "uppercase",
  },
  engineRow: { flexDirection: "row", gap: 8, marginBottom: 12 },
  engineChoice: {
    backgroundColor: colorTokens.surface.canvas,
    borderColor: colorTokens.border.default,
    borderRadius: 10,
    borderWidth: 1,
    flex: 1,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  engineChoiceSelected: {
    backgroundColor: rgbaToken(colorTokens.status.infoRgb, 0.12),
    borderColor: colorTokens.status.info,
  },
  engineName: {
    color: colorTokens.text.secondary,
    fontSize: 12,
    fontWeight: "700",
  },
  engineNameSelected: { color: colorTokens.status.info },
  engineDetail: { color: colorTokens.text.muted, fontSize: 9, marginTop: 3 },
  profileRow: { gap: 8, paddingBottom: 12 },
  profileChip: {
    backgroundColor: colorTokens.surface.canvas,
    borderColor: colorTokens.border.default,
    borderRadius: 10,
    borderWidth: 1,
    minWidth: 130,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  profileChipSelected: {
    backgroundColor: rgbaToken(colorTokens.status.infoRgb, 0.12),
    borderColor: colorTokens.status.info,
  },
  profileName: {
    color: colorTokens.text.secondary,
    fontSize: 12,
    fontWeight: "700",
  },
  profileNameSelected: { color: colorTokens.status.info },
  profileVoice: { color: colorTokens.text.muted, fontSize: 10, marginTop: 2 },
  textInput: {
    backgroundColor: colorTokens.surface.canvas,
    borderColor: colorTokens.border.default,
    borderRadius: 10,
    borderWidth: 1,
    color: colorTokens.text.primary,
    fontSize: 13,
    minHeight: 90,
    padding: 12,
    textAlignVertical: "top",
  },
  buttonRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 13 },
  button: {
    alignItems: "center",
    backgroundColor: colorTokens.surface.canvas,
    borderColor: colorTokens.border.default,
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    minHeight: 38,
    paddingHorizontal: 12,
  },
  buttonPrimary: {
    backgroundColor: colorTokens.action.primaryBg,
    borderColor: colorTokens.action.primaryBg,
  },
  buttonDestructive: {
    backgroundColor: rgbaToken(colorTokens.status.errorRgb, 0.08),
    borderColor: rgbaToken(colorTokens.status.errorRgb, 0.45),
  },
  buttonDisabled: { opacity: 0.42 },
  buttonText: {
    color: colorTokens.text.primary,
    fontSize: 12,
    fontWeight: "700",
  },
  buttonTextPrimary: { color: colorTokens.text.inverse },
  buttonTextDestructive: { color: colorTokens.status.error },
  statusRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
    marginTop: 12,
  },
  status: {
    color: colorTokens.text.secondary,
    flex: 1,
    fontSize: 11,
    lineHeight: 16,
  },
  metric: { color: colorTokens.text.muted, fontSize: 10 },
  error: { color: colorTokens.status.error, fontSize: 11, marginTop: 7 },
  badge: {
    backgroundColor: colorTokens.surface.canvas,
    borderColor: colorTokens.border.default,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  badgeReady: {
    backgroundColor: rgbaToken(colorTokens.status.successRgb, 0.12),
    borderColor: rgbaToken(colorTokens.status.successRgb, 0.5),
  },
  badgeText: {
    color: colorTokens.text.secondary,
    fontSize: 9,
    fontWeight: "700",
    textTransform: "uppercase",
  },
});
