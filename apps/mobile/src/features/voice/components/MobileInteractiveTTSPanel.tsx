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
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../../utils/mobileActionFailure";

const DEFAULT_TEXT =
  "Welcome to interactive speech. This sentence arrives in small parts so playback can begin quickly and be stopped at any time.";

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
  const [profileLoadAttempt, setProfileLoadAttempt] = useState(0);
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
    setLoadingProfiles(true);
    setError(null);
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
        setError(
          getMobileActionFailureFeedback(
            cause,
            {
              title: "Voices unavailable",
              message: "We couldn't load the available voices. Try again.",
            },
            { operation: "voice.interactive_tts.profiles.load" },
          ).message,
        );
        setStatus("Voice profiles unavailable.");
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
      void closeAudioSession(player, "voice.interactive_tts.audio_cleanup");
    };
  }, [profileLoadAttempt]);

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
        setError(
          getMobileActionFailureFeedback(
            cause,
            {
              title: "Audio stopped",
              message: "Speech playback stopped. Reconnect and try again.",
            },
            { operation: "voice.interactive_tts.audio" },
          ).message,
        );
        setStatus("Audio playback stopped.");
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
        setError(
          getMobileActionFailureFeedback(
            { code: event.code },
            {
              title: "Connection stopped",
              message:
                "The speech connection stopped unexpectedly. Reconnect and try again.",
            },
            { operation: "voice.interactive_tts.stream" },
          ).message,
        );
        setStatus("Connection stopped unexpectedly.");
      },
      onPlaybackReset: () => player.clearOutput(),
      onStateChange: (state) => {
        if (mountedRef.current) setConnectionState(state);
      },
      onUtteranceStarted: () => {
        if (mountedRef.current) setStatus("Receiving speech audio…");
      },
      onUtteranceDone: (event) => {
        if (!mountedRef.current) return;
        if (event.status === "completed") player.finishOutput();
        setUtteranceActive(false);
        setStatus(
          event.status === "completed"
            ? "Speech complete. The connection is ready for more text."
            : "Speech stopped. The connection is ready to try again.",
        );
      },
      onDisconnect: () => {
        connectInFlightRef.current = false;
        if (clientRef.current === client) {
          clientRef.current = null;
          playerRef.current = null;
          void closeAudioSession(
            player,
            "voice.interactive_tts.disconnect_cleanup",
          );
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
        void closeAudioSession(
          player,
          "voice.interactive_tts.stale_audio_cleanup",
        );
        return;
      }
      await client.connect(selectedProfileId);
      if (
        clientRef.current !== client ||
        !mountedRef.current ||
        connectionGenerationRef.current !== generation
      ) {
        client.disconnect();
        void closeAudioSession(
          player,
          "voice.interactive_tts.stale_audio_cleanup",
        );
        return;
      }
      connectInFlightRef.current = false;
      setStatus("Connected. Enter text when you're ready.");
    } catch (cause) {
      client.disconnect();
      void closeAudioSession(
        player,
        "voice.interactive_tts.failed_start_cleanup",
      );
      if (clientRef.current === client) clientRef.current = null;
      if (playerRef.current === player) playerRef.current = null;
      connectInFlightRef.current = false;
      if (
        mountedRef.current &&
        connectionGenerationRef.current === generation
      ) {
        setConnectionState("disconnected");
        setError(
          getMobileActionFailureFeedback(
            cause,
            {
              title: "Connection failed",
              message: "We couldn't connect to this voice. Try again.",
            },
            { operation: "voice.interactive_tts.connect" },
          ).message,
        );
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
    setStatus("Sending text for speech…");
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
        setStatus("Text sent. Waiting for speech audio…");
      }
    } catch (cause) {
      if (streamGenerationRef.current !== generation) return;
      setUtteranceActive(false);
      setError(
        getMobileActionFailureFeedback(
          cause,
          {
            title: "Speech not generated",
            message: "The text wasn't spoken. Try streaming it again.",
          },
          { operation: "voice.interactive_tts.utterance" },
        ).message,
      );
      setStatus("Speech generation failed.");
    }
  };

  const interrupt = () => {
    streamGenerationRef.current += 1;
    clientRef.current?.interrupt("mobile_voice_lab");
    setStatus("Stopping speech…");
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
    } catch (cause) {
      reportMobileActionFailure(cause, {
        operation: "voice.interactive_tts.disconnect",
      });
    } finally {
      await closeAudioSession(
        player,
        "voice.interactive_tts.disconnect_cleanup",
      );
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
          <Text style={styles.heading}>Interactive Speech</Text>
          <Text style={styles.caption}>
            Send text, hear it spoken, and stop playback at any time
          </Text>
        </View>
        <StateBadge state={connectionState} />
      </View>

      <Text style={styles.label}>Audio mode</Text>
      <View style={styles.engineRow}>
        {VOICE_LAB_AUDIO_ENGINES.map((engine) => {
          const selected = engine.id === audioEngine;
          return (
            <Pressable
              accessibilityLabel={`Use ${engine.label}`}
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

      <Text style={styles.label}>Voice</Text>
      {loadingProfiles ? (
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel="Loading voices"
        >
          <ActivityIndicator color={colorTokens.status.info} />
        </View>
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
                accessibilityLabel={`${profile.display_name}, ${profile.voice_display_name}`}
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

      <Text style={styles.label}>Text to speak</Text>
      <TextInput
        accessibilityLabel="Text to speak"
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
          label="Speak text"
          onPress={() => void streamText()}
          primary
          testID="interactive-tts-stream"
        />
        <ActionButton
          disabled={disabled || !utteranceActive}
          icon={<Pause size={16} color={colorTokens.status.error} />}
          label="Stop speech"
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
          {playing
            ? "Playing speech"
            : audioBytes > 0
              ? "Speech audio received"
              : "Waiting for speech"}
        </Text>
      </View>
      {error ? (
        <View style={styles.errorContainer}>
          <Text
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            style={styles.error}
          >
            {error}
          </Text>
          {!loadingProfiles && profiles.length === 0 ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setProfileLoadAttempt((attempt) => attempt + 1)}
              style={styles.retry}
            >
              <Text style={styles.retryText}>Try Again</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function StateBadge({ state }: { state: InteractiveTTSConnectionState }) {
  const label =
    state === "ready"
      ? "Connected"
      : state === "connecting"
        ? "Connecting"
        : state === "closing"
          ? "Closing"
          : "Not connected";
  return (
    <View style={[styles.badge, state === "ready" && styles.badgeReady]}>
      <Text style={styles.badgeText}>{label}</Text>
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
      accessibilityState={{ disabled }}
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

async function closeAudioSession(
  player: RealtimeVoiceAudioSession | null,
  operation: string,
): Promise<void> {
  try {
    await player?.close();
  } catch (cause) {
    reportMobileActionFailure(cause, { operation });
  }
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
  errorContainer: { alignItems: "flex-start", marginTop: 7 },
  error: { color: colorTokens.status.error, fontSize: 11 },
  retry: {
    backgroundColor: colorTokens.action.primaryBg,
    borderRadius: 8,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  retryText: {
    color: colorTokens.text.inverse,
    fontSize: 11,
    fontWeight: "700",
  },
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
