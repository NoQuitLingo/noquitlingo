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
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useUsageCapabilities } from "@lumoralingo/shared";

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
import { rgbaToken } from "../../../styles";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../../utils/mobileActionFailure";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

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
  const { formatMessage, t } = useI18n();
  const usage = useUsageCapabilities();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [profiles, setProfiles] = useState<InteractiveTTSProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(
    null,
  );
  const [text, setText] = useState(DEFAULT_TEXT);
  const [connectionState, setConnectionState] =
    useState<InteractiveTTSConnectionState>("disconnected");
  const [utteranceActive, setUtteranceActive] = useState(false);
  const [status, setStatus] = useState<MessageDescriptor>(() =>
    describeMessage("voice:interactive.status.initial"),
  );
  const [error, setError] = useState<MessageDescriptor | null>(null);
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
          describeMessage(
            catalog.profiles.length
              ? "voice:interactive.status.ready"
              : "voice:interactive.status.noProfiles",
          ),
        );
      })
      .catch((cause) => {
        if (cancelled) return;
        setError(
          getMobileActionFailureFeedback(
            cause,
            {
              titleDescriptor: describeMessage(
                "voice:interactive.errors.voicesUnavailableTitle",
              ),
              messageDescriptor: describeMessage(
                "voice:interactive.errors.voicesUnavailableMessage",
              ),
            },
            { operation: "voice.interactive_tts.profiles.load" },
          ).messageDescriptor,
        );
        setStatus(
          describeMessage("voice:interactive.status.profilesUnavailable"),
        );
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
      !usage.canGenerate("interactive_speech") ||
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
    setStatus(describeMessage("voice:interactive.status.connecting"));

    const player = createVoiceLabAudioSession(audioEngine, {
      onError: (cause) => {
        if (!mountedRef.current) return;
        setError(
          getMobileActionFailureFeedback(
            cause,
            {
              titleDescriptor: describeMessage(
                "voice:interactive.errors.audioStoppedTitle",
              ),
              messageDescriptor: describeMessage(
                "voice:interactive.errors.audioStoppedMessage",
              ),
            },
            { operation: "voice.interactive_tts.audio" },
          ).messageDescriptor,
        );
        setStatus(describeMessage("voice:interactive.status.audioStopped"));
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
        usage.reportFailure("interactive_speech", event);
        setError(
          getMobileActionFailureFeedback(
            event,
            {
              titleDescriptor: describeMessage(
                "voice:interactive.errors.connectionStoppedTitle",
              ),
              messageDescriptor: describeMessage(
                "voice:interactive.errors.connectionStoppedMessage",
              ),
            },
            { operation: "voice.interactive_tts.stream" },
          ).messageDescriptor,
        );
        setStatus(
          describeMessage("voice:interactive.status.connectionStopped"),
        );
      },
      onPlaybackReset: () => player.clearOutput(),
      onStateChange: (state) => {
        if (mountedRef.current) setConnectionState(state);
      },
      onUtteranceStarted: () => {
        if (mountedRef.current) {
          setStatus(describeMessage("voice:interactive.status.receiving"));
        }
      },
      onUtteranceDone: (event) => {
        if (!mountedRef.current) return;
        if (event.status === "completed") player.finishOutput();
        setUtteranceActive(false);
        setStatus(
          describeMessage(
            event.status === "completed"
              ? "voice:interactive.status.complete"
              : "voice:interactive.status.stopped",
          ),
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
          setStatus(describeMessage("voice:interactive.status.disconnected"));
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
      setStatus(describeMessage("voice:interactive.status.connected"));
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
        usage.reportFailure("interactive_speech", cause);
        setConnectionState("disconnected");
        setError(
          getMobileActionFailureFeedback(
            cause,
            {
              titleDescriptor: describeMessage(
                "voice:interactive.errors.connectionFailedTitle",
              ),
              messageDescriptor: describeMessage(
                "voice:interactive.errors.connectionFailedMessage",
              ),
            },
            { operation: "voice.interactive_tts.connect" },
          ).messageDescriptor,
        );
        setStatus(describeMessage("voice:interactive.status.connectionFailed"));
      }
    }
  };

  const streamText = async () => {
    const client = clientRef.current;
    if (
      !usage.canGenerate("interactive_speech") ||
      !client ||
      !connected ||
      utteranceActive ||
      !text.trim()
    )
      return;
    const generation = streamGenerationRef.current + 1;
    streamGenerationRef.current = generation;
    setError(null);
    setAudioBytes(0);
    setUtteranceActive(true);
    setStatus(describeMessage("voice:interactive.status.sending"));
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
        setStatus(describeMessage("voice:interactive.status.waitingForAudio"));
      }
    } catch (cause) {
      if (streamGenerationRef.current !== generation) return;
      setUtteranceActive(false);
      setError(
        getMobileActionFailureFeedback(
          cause,
          {
            titleDescriptor: describeMessage(
              "voice:interactive.errors.speechFailedTitle",
            ),
            messageDescriptor: describeMessage(
              "voice:interactive.errors.speechFailedMessage",
            ),
          },
          { operation: "voice.interactive_tts.utterance" },
        ).messageDescriptor,
      );
      setStatus(describeMessage("voice:interactive.status.generationFailed"));
    }
  };

  const interrupt = () => {
    streamGenerationRef.current += 1;
    clientRef.current?.interrupt("mobile_voice_lab");
    setStatus(describeMessage("voice:interactive.status.stopping"));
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
        setStatus(describeMessage("voice:interactive.status.disconnected"));
      }
    }
  };

  return (
    <View style={themedStyles.card} testID="mobile-interactive-tts-panel">
      <View style={themedStyles.headingRow}>
        <Radio size={18} color={colors.status.info} />
        <View style={themedStyles.headingCopy}>
          <Text style={themedStyles.heading}>
            {t("voice:interactive.title")}
          </Text>
          <Text style={themedStyles.caption}>
            {t("voice:interactive.caption")}
          </Text>
        </View>
        <StateBadge state={connectionState} />
      </View>

      <Text style={themedStyles.label}>{t("voice:interactive.audioMode")}</Text>
      <View style={themedStyles.engineRow}>
        {VOICE_LAB_AUDIO_ENGINES.map((engine) => {
          const selected = engine.id === audioEngine;
          const engineLabel = t(
            engine.id === "rnaa-pcm"
              ? "voice:audioEngines.lowDelay.label"
              : "voice:audioEngines.compatible.label",
          );
          const engineDetail = t(
            engine.id === "rnaa-pcm"
              ? "voice:audioEngines.lowDelay.detail"
              : "voice:audioEngines.compatible.detail",
          );
          return (
            <Pressable
              accessibilityLabel={t("voice:audioEngines.useA11y", {
                engine: engineLabel,
              })}
              accessibilityRole="button"
              accessibilityState={{
                selected,
                disabled: connectionState !== "disconnected" || disabled,
              }}
              disabled={connectionState !== "disconnected" || disabled}
              key={engine.id}
              onPress={() => setAudioEngine(engine.id)}
              style={[
                themedStyles.engineChoice,
                selected && themedStyles.engineChoiceSelected,
              ]}
              testID={`interactive-tts-engine-${engine.id}`}
            >
              <Text
                style={[
                  themedStyles.engineName,
                  selected && themedStyles.engineNameSelected,
                ]}
              >
                {engineLabel}
              </Text>
              <Text style={themedStyles.engineDetail}>{engineDetail}</Text>
            </Pressable>
          );
        })}
      </View>

      <Text style={themedStyles.label}>{t("voice:interactive.voice")}</Text>
      {loadingProfiles ? (
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={t("voice:interactive.loadingVoices")}
        >
          <ActivityIndicator color={colors.status.info} />
        </View>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={themedStyles.profileRow}
        >
          {profiles.map((profile) => {
            const selected = profile.id === selectedProfileId;
            return (
              <Pressable
                accessibilityLabel={t("voice:interactive.profileA11y", {
                  profile: profile.display_name,
                  voice: profile.voice_display_name,
                })}
                accessibilityRole="button"
                accessibilityState={{
                  selected,
                  disabled: connected || disabled,
                }}
                disabled={connected || disabled}
                key={profile.id}
                onPress={() => setSelectedProfileId(profile.id)}
                style={[
                  themedStyles.profileChip,
                  selected && themedStyles.profileChipSelected,
                ]}
              >
                <Text
                  style={[
                    themedStyles.profileName,
                    selected && themedStyles.profileNameSelected,
                  ]}
                >
                  {profile.display_name}
                </Text>
                <Text style={themedStyles.profileVoice}>
                  {profile.voice_display_name}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      <Text style={themedStyles.label}>
        {t("voice:interactive.textToSpeak")}
      </Text>
      <TextInput
        accessibilityLabel={t("voice:interactive.textToSpeak")}
        editable={!utteranceActive}
        multiline
        onChangeText={setText}
        style={themedStyles.textInput}
        value={text}
      />

      <View style={themedStyles.buttonRow}>
        {!connected ? (
          <ActionButton
            disabled={
              disabled ||
              connectionState !== "disconnected" ||
              !usage.canGenerate("interactive_speech") ||
              !selectedProfileId
            }
            icon={
              connectionState === "connecting" ? (
                <ActivityIndicator size="small" color={colors.text.inverse} />
              ) : (
                <Radio size={16} color={colors.text.inverse} />
              )
            }
            label={t("voice:interactive.connect")}
            onPress={() => void connect()}
            primary
            testID="interactive-tts-connect"
          />
        ) : (
          <ActionButton
            icon={<Unplug size={16} color={colors.text.primary} />}
            label={t("voice:interactive.disconnect")}
            onPress={() => void disconnect()}
          />
        )}
        <ActionButton
          disabled={
            disabled ||
            !usage.canGenerate("interactive_speech") ||
            !connected ||
            utteranceActive ||
            !text.trim()
          }
          icon={<Play size={16} color={colors.text.inverse} />}
          label={t("voice:interactive.speakText")}
          onPress={() => void streamText()}
          primary
          testID="interactive-tts-stream"
        />
        <ActionButton
          disabled={disabled || !utteranceActive}
          icon={<Pause size={16} color={colors.status.error} />}
          label={t("voice:interactive.stopSpeech")}
          onPress={interrupt}
          destructive
          testID="interactive-tts-interrupt"
        />
      </View>

      <View style={themedStyles.statusRow}>
        <Text accessibilityLiveRegion="polite" style={themedStyles.status}>
          {formatMessage(status)}
        </Text>
        <Text style={themedStyles.metric}>
          {t(
            playing
              ? "voice:interactive.metrics.playing"
              : audioBytes > 0
                ? "voice:interactive.metrics.received"
                : "voice:interactive.metrics.waiting",
          )}
        </Text>
      </View>
      {error ? (
        <View style={themedStyles.errorContainer}>
          <Text
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            style={themedStyles.error}
          >
            {formatMessage(error)}
          </Text>
          {!loadingProfiles && profiles.length === 0 ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setProfileLoadAttempt((attempt) => attempt + 1)}
              style={themedStyles.retry}
            >
              <Text style={themedStyles.retryText}>
                {t("voice:interactive.retry")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function StateBadge({ state }: { state: InteractiveTTSConnectionState }) {
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const label = t(
    state === "ready"
      ? "voice:interactive.states.connected"
      : state === "connecting"
        ? "voice:interactive.states.connecting"
        : state === "closing"
          ? "voice:interactive.states.closing"
          : "voice:interactive.states.disconnected",
  );
  return (
    <View
      style={[themedStyles.badge, state === "ready" && themedStyles.badgeReady]}
    >
      <Text style={themedStyles.badgeText}>{label}</Text>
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
  const themedStyles = useThemedStyles(styles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        themedStyles.button,
        primary && themedStyles.buttonPrimary,
        destructive && themedStyles.buttonDestructive,
        disabled && themedStyles.buttonDisabled,
      ]}
      testID={testID}
    >
      {icon}
      <Text
        style={[
          themedStyles.buttonText,
          primary && themedStyles.buttonTextPrimary,
          destructive && themedStyles.buttonTextDestructive,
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

const styles = createThemedStyles(({ colors }) => ({
  card: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 16,
    padding: 16,
  },
  headingRow: { alignItems: "center", flexDirection: "row", marginBottom: 16 },
  headingCopy: { flex: 1, marginStart: 10 },
  heading: { color: colors.text.primary, fontSize: 16, fontWeight: "700" },
  caption: { color: colors.text.muted, fontSize: 11, marginTop: 2 },
  label: {
    color: colors.text.secondary,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.5,
    marginBottom: 7,
    marginTop: 4,
    textTransform: "uppercase",
  },
  engineRow: { flexDirection: "row", gap: 8, marginBottom: 12 },
  engineChoice: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 10,
    borderWidth: 1,
    flex: 1,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  engineChoiceSelected: {
    backgroundColor: rgbaToken(colors.status.infoRgb, 0.12),
    borderColor: colors.status.info,
  },
  engineName: {
    color: colors.text.secondary,
    fontSize: 12,
    fontWeight: "700",
  },
  engineNameSelected: { color: colors.status.info },
  engineDetail: { color: colors.text.muted, fontSize: 9, marginTop: 3 },
  profileRow: { gap: 8, paddingBottom: 12 },
  profileChip: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 10,
    borderWidth: 1,
    minWidth: 130,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  profileChipSelected: {
    backgroundColor: rgbaToken(colors.status.infoRgb, 0.12),
    borderColor: colors.status.info,
  },
  profileName: {
    color: colors.text.secondary,
    fontSize: 12,
    fontWeight: "700",
  },
  profileNameSelected: { color: colors.status.info },
  profileVoice: { color: colors.text.muted, fontSize: 10, marginTop: 2 },
  textInput: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 10,
    borderWidth: 1,
    color: colors.text.primary,
    fontSize: 13,
    minHeight: 90,
    padding: 12,
    textAlignVertical: "top",
  },
  buttonRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 13 },
  button: {
    alignItems: "center",
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    minHeight: 38,
    paddingHorizontal: 12,
  },
  buttonPrimary: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
  },
  buttonDestructive: {
    backgroundColor: rgbaToken(colors.status.errorRgb, 0.08),
    borderColor: rgbaToken(colors.status.errorRgb, 0.45),
  },
  buttonDisabled: { opacity: 0.42 },
  buttonText: {
    color: colors.text.primary,
    fontSize: 12,
    fontWeight: "700",
  },
  buttonTextPrimary: { color: colors.text.inverse },
  buttonTextDestructive: { color: colors.status.error },
  statusRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
    marginTop: 12,
  },
  status: {
    color: colors.text.secondary,
    flex: 1,
    fontSize: 11,
    lineHeight: 16,
  },
  metric: { color: colors.text.muted, fontSize: 10 },
  errorContainer: { alignItems: "flex-start", marginTop: 7 },
  error: { color: colors.status.error, fontSize: 11 },
  retry: {
    backgroundColor: colors.action.primaryBg,
    borderRadius: 8,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  retryText: {
    color: colors.text.inverse,
    fontSize: 11,
    fontWeight: "700",
  },
  badge: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  badgeReady: {
    backgroundColor: rgbaToken(colors.status.successRgb, 0.12),
    borderColor: rgbaToken(colors.status.successRgb, 0.5),
  },
  badgeText: {
    color: colors.text.secondary,
    fontSize: 9,
    fontWeight: "700",
    textTransform: "uppercase",
  },
}));
