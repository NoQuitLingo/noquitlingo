import {
  playMobileHaptic,
  suppressMobileHaptics,
} from "../../../lib/mobileHaptics";
import { AudioLines, Mic, MicOff, Pause, Radio } from "lucide-react-native";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  requestRecordingPermissionsAsync,
  useAudioStream,
  type AudioStreamBuffer,
} from "expo-audio";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useUsageCapabilities } from "@lumoralingo/shared";
import { useSavedVoiceHistory, useCacheAdmission } from "@lumoralingo/shared";
import { authService } from "@lumoralingo/api";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { openVoiceHistory } from "@lumoralingo/shared/local-data";

import type { RealtimeVoiceAudioSession } from "../../../services/voice/RealtimeVoiceAudioSession";
import {
  createVoiceLabAudioSession,
  type VoiceLabAudioEngine,
  VOICE_LAB_AUDIO_ENGINES,
} from "../../../services/voice/createVoiceLabAudioSession";
import {
  RealtimeConversationClient,
  type ConversationTranscriptEvent,
  type RealtimeConversationConnectionState,
} from "../../../services/voice/RealtimeConversationClient";
import {
  calculatePcm16Level,
  normalizePcm16Mono,
} from "../../../services/voice/pcmAudio";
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

const DEFAULT_INSTRUCTION =
  "You are a concise English conversation coach. Respond naturally, then give one brief correction when useful.";

export type ConversationPhase =
  "idle" | "connecting" | "listening" | "responding" | "stopping" | "error";

interface TranscriptRow {
  id: string;
  role: "user" | "assistant";
  text: string;
  final: boolean;
}

interface MobileRealtimeConversationPanelProps {
  caption?: string;
  disabled?: boolean;
  initialInstruction?: string;
  onConnectionStateChange?: (
    state: RealtimeConversationConnectionState,
  ) => void;
  onPhaseChange?: (phase: ConversationPhase) => void;
  onSessionStarted?: (profileId: string) => void;
  onTranscript?: (event: ConversationTranscriptEvent) => void;
  showAudioEngineSelector?: boolean;
  showInstruction?: boolean;
  startLabel?: string;
  title?: string;
}

export default function MobileRealtimeConversationPanel({
  caption,
  disabled = false,
  initialInstruction = DEFAULT_INSTRUCTION,
  onConnectionStateChange,
  onPhaseChange,
  onSessionStarted,
  onTranscript,
  showAudioEngineSelector = false,
  showInstruction = true,
  startLabel,
  title,
}: MobileRealtimeConversationPanelProps = {}) {
  const { formatMessage, formatter, t } = useI18n();
  const usage = useUsageCapabilities();
  const { colors } = useMobileTheme();
  const resolvedCaption = caption ?? t("voice:conversation.defaultCaption");
  const resolvedStartLabel = startLabel ?? t("voice:conversation.startSession");
  const resolvedTitle = title ?? t("voice:conversation.defaultTitle");
  const themedStyles = useThemedStyles(styles);
  const [connectionState, setConnectionState] =
    useState<RealtimeConversationConnectionState>("disconnected");
  const [phase, setPhase] = useState<ConversationPhase>("idle");
  const [instruction, setInstruction] = useState(initialInstruction);
  const [status, setStatus] = useState<MessageDescriptor>(() =>
    describeMessage("voice:conversation.status.initial"),
  );
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [microphonePermissionDenied, setMicrophonePermissionDenied] =
    useState(false);
  const [microphoneLevel, setMicrophoneLevel] = useState(0);
  const [outputBytes, setOutputBytes] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [transcripts, setTranscripts] = useState<TranscriptRow[]>([]);
  const savedHistory = useSavedVoiceHistory("conversation");
  const { scope, epoch } = useCacheAdmission(getMobileClientCache());
  const visibleTranscripts = transcripts.length
    ? transcripts
    : (showAudioEngineSelector ? [] : (savedHistory.data ?? [])).map((row) => ({
        ...row,
        final: true,
      }));
  const [audioEngine, setAudioEngine] =
    useState<VoiceLabAudioEngine>("expo-wav");
  const clientRef = useRef<RealtimeConversationClient | null>(null);
  const playerRef = useRef<RealtimeVoiceAudioSession | null>(null);
  const mountedRef = useRef(true);
  const sessionGenerationRef = useRef(0);
  const startInFlightRef = useRef(false);

  const handleAudioBuffer = useCallback((event: AudioStreamBuffer) => {
    const client = clientRef.current;
    if (!client || client.connectionState !== "ready") return;
    const source = event.data as ArrayBuffer;
    setMicrophoneLevel(calculatePcm16Level(source));
    const normalized = normalizePcm16Mono(
      source,
      event.sampleRate,
      event.channels,
    );
    if (normalized.byteLength) client.sendAudio(normalized);
  }, []);

  const { stream: audioStream } = useAudioStream({
    sampleRate: 16_000,
    channels: 1,
    encoding: "int16",
    onBuffer: handleAudioBuffer,
  });
  const captureHapticsRef = useRef<(() => void) | null>(null);
  const audioStreamRef = useRef(audioStream);
  audioStreamRef.current = audioStream;

  useEffect(() => {
    onConnectionStateChange?.(connectionState);
  }, [connectionState, onConnectionStateChange]);

  useEffect(() => {
    onPhaseChange?.(phase);
  }, [onPhaseChange, phase]);

  useEffect(() => {
    if (connectionState === "disconnected") {
      setInstruction(initialInstruction);
    }
  }, [connectionState, initialInstruction]);

  const stopSession = useCallback(async () => {
    if (
      !clientRef.current &&
      connectionState === "disconnected" &&
      !startInFlightRef.current
    ) {
      return;
    }
    sessionGenerationRef.current += 1;
    startInFlightRef.current = false;
    setPhase("stopping");
    setStatus(describeMessage("voice:conversation.status.closing"));
    try {
      audioStreamRef.current.stop();
    } catch {
      // Capture may already be stopped after a native interruption.
    }
    setMicrophoneLevel(0);
    const client = clientRef.current;
    const player = playerRef.current;
    const releaseHaptics = captureHapticsRef.current;
    captureHapticsRef.current = null;
    clientRef.current = null;
    playerRef.current = null;
    try {
      await client?.close();
    } catch (cause) {
      reportMobileActionFailure(cause, {
        operation: "voice.conversation.disconnect",
      });
    } finally {
      await closeConversationAudioSession(
        player,
        "voice.conversation.audio_cleanup",
      );
      releaseHaptics?.();
      if (mountedRef.current) {
        setConnectionState("disconnected");
        setPhase("idle");
        setPlaying(false);
        setStatus(describeMessage("voice:conversation.status.stopped"));
      }
    }
  }, [connectionState]);

  const stopSessionRef = useRef(stopSession);
  stopSessionRef.current = stopSession;
  useEffect(() => {
    setTranscripts([]);
    void stopSessionRef.current();
  }, [scope, epoch]);

  useEffect(() => {
    mountedRef.current = true;
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (
        nextState !== "active" &&
        (clientRef.current || startInFlightRef.current)
      ) {
        void stopSessionRef.current();
      }
    });
    return () => {
      mountedRef.current = false;
      sessionGenerationRef.current += 1;
      startInFlightRef.current = false;
      subscription.remove();
      try {
        audioStreamRef.current.stop();
      } catch {
        // Capture may not have started.
      }
      const client = clientRef.current;
      const player = playerRef.current;
      clientRef.current = null;
      playerRef.current = null;
      const releaseHaptics = captureHapticsRef.current;
      captureHapticsRef.current = null;
      client?.disconnect();
      void closeConversationAudioSession(
        player,
        "voice.conversation.audio_cleanup",
      ).finally(() => releaseHaptics?.());
    };
  }, []);

  const startSession = async () => {
    if (
      disabled ||
      !usage.canGenerate("realtime_conversation") ||
      connectionState !== "disconnected" ||
      startInFlightRef.current
    ) {
      return;
    }
    startInFlightRef.current = true;
    const generation = sessionGenerationRef.current + 1;
    sessionGenerationRef.current = generation;
    setError(null);
    setMicrophonePermissionDenied(false);
    setOutputBytes(0);
    setTranscripts([]);
    setMicrophoneLevel(0);
    setPhase("connecting");
    setStatus(
      describeMessage("voice:conversation.status.requestingMicrophone"),
    );

    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        startInFlightRef.current = false;
        setPhase("error");
        setMicrophonePermissionDenied(true);
        setError(describeMessage("voice:conversation.errors.microphoneDenied"));
        setStatus(
          describeMessage("voice:conversation.status.microphoneNeeded"),
        );
        return;
      }
    } catch (cause) {
      startInFlightRef.current = false;
      if (!mountedRef.current || sessionGenerationRef.current !== generation) {
        return;
      }
      setPhase("error");
      setError(
        getMobileActionFailureFeedback(
          cause,
          {
            titleDescriptor: describeMessage(
              "voice:conversation.errors.microphoneUnavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "voice:conversation.errors.microphoneUnavailableMessage",
            ),
          },
          { operation: "voice.microphone_permission.check" },
        ).messageDescriptor,
      );
      setStatus(
        describeMessage("voice:conversation.status.microphoneCheckFailed"),
      );
      return;
    }
    if (!mountedRef.current || sessionGenerationRef.current !== generation) {
      startInFlightRef.current = false;
      return;
    }

    const player = createVoiceLabAudioSession(
      audioEngine,
      {
        onInputPcm: (pcm16) => {
          const activeClient = clientRef.current;
          if (!activeClient || activeClient.connectionState !== "ready") return;
          if (mountedRef.current) {
            setMicrophoneLevel(calculatePcm16Level(pcm16));
          }
          activeClient.sendAudio(pcm16);
        },
        onError: (cause) => {
          if (!mountedRef.current) return;
          setError(
            getMobileActionFailureFeedback(
              cause,
              {
                titleDescriptor: describeMessage(
                  "voice:conversation.errors.audioStoppedTitle",
                ),
                messageDescriptor: describeMessage(
                  "voice:conversation.errors.audioStoppedMessage",
                ),
              },
              { operation: "voice.conversation.audio" },
            ).messageDescriptor,
          );
          setPhase("error");
          setStatus(describeMessage("voice:conversation.status.audioStopped"));
        },
        onPlaybackChange: (nextPlaying) => {
          if (mountedRef.current) setPlaying(nextPlaying);
        },
      },
      "duplex",
    );
    const runtimeCurrent = authService.captureRuntimeGuard();
    const historyOwner = showAudioEngineSelector
      ? Promise.resolve(null)
      : openVoiceHistory("conversation").catch(() => null);
    const client = new RealtimeConversationClient({
      onAudioChunk: (chunk) => {
        if (mountedRef.current) {
          setOutputBytes((current) => current + chunk.byteLength);
        }
        player.enqueueOutput(chunk);
      },
      onError: (event) => {
        if (!mountedRef.current) return;
        usage.reportFailure("realtime_conversation", event);
        setError(
          getMobileActionFailureFeedback(
            event,
            {
              titleDescriptor: describeMessage(
                "voice:conversation.errors.conversationStoppedTitle",
              ),
              messageDescriptor: describeMessage(
                "voice:conversation.errors.conversationStoppedMessage",
              ),
            },
            { operation: "voice.conversation.stream" },
          ).messageDescriptor,
        );
        setPhase("error");
        setStatus(
          describeMessage("voice:conversation.status.conversationStopped"),
        );
      },
      onInputReady: () => {
        if (!mountedRef.current) return;
        setPhase("listening");
        setStatus(
          describeMessage("voice:conversation.status.listeningContinuously"),
        );
      },
      onPlaybackReset: () => player.clearOutput(),
      onResponseStarted: () => {
        player.clearOutput();
        if (!mountedRef.current) return;
        setPhase("responding");
        setStatus(
          describeMessage("voice:conversation.status.assistantResponding"),
        );
      },
      onResponseDone: (event) => {
        if (event.status === "completed") {
          player.finishOutput();
          if (mountedRef.current) {
            setStatus(
              describeMessage("voice:conversation.status.responseComplete"),
            );
          }
        } else {
          player.clearOutput();
          if (mountedRef.current) {
            setStatus(
              describeMessage("voice:conversation.status.responseStopped"),
            );
          }
        }
      },
      onStateChange: (state) => {
        if (mountedRef.current) setConnectionState(state);
      },
      onTranscript: (event) => {
        if (
          mountedRef.current &&
          runtimeCurrent() &&
          sessionGenerationRef.current === generation
        ) {
          setTranscripts((current) => updateTranscripts(current, event));
          onTranscript?.(event);
          if (
            event.type === "transcript.done" &&
            event.status === "final" &&
            event.text.trim()
          ) {
            void historyOwner
              .then((owner) =>
                owner?.save({
                  id: event.transcript_id,
                  role: event.role,
                  text: event.text,
                }),
              )
              .catch((cause) => {
                reportMobileActionFailure(cause, {
                  operation: "voice.history.save",
                  severity: "warning",
                });
              });
          }
        }
      },
      onDisconnect: () => {
        startInFlightRef.current = false;
        try {
          audioStreamRef.current.stop();
        } catch {
          // Native capture may already be stopped.
        }
        if (clientRef.current === client) {
          clientRef.current = null;
          playerRef.current = null;
          const releaseHaptics = captureHapticsRef.current;
          captureHapticsRef.current = null;
          void closeConversationAudioSession(
            player,
            "voice.conversation.disconnect_cleanup",
          ).finally(() => releaseHaptics?.());
          setPhase("idle");
          setStatus(describeMessage("voice:conversation.status.disconnected"));
        }
        if (mountedRef.current) {
          setMicrophoneLevel(0);
          setPlaying(false);
        }
      },
    });
    clientRef.current = client;
    playerRef.current = player;

    let startingCapture = false;
    let releaseSessionHaptics: (() => void) | null = null;
    try {
      setStatus(
        describeMessage("voice:conversation.status.connectingSecurely"),
      );
      await player.prepare();
      if (!mountedRef.current || sessionGenerationRef.current !== generation) {
        client.disconnect();
        void closeConversationAudioSession(
          player,
          "voice.conversation.stale_audio_cleanup",
        );
        return;
      }
      const ready = await client.connect({ systemInstruction: instruction });
      if (
        clientRef.current !== client ||
        !mountedRef.current ||
        sessionGenerationRef.current !== generation
      ) {
        client.disconnect();
        void closeConversationAudioSession(
          player,
          "voice.conversation.stale_audio_cleanup",
        );
        return;
      }
      releaseSessionHaptics = suppressMobileHaptics();
      captureHapticsRef.current = releaseSessionHaptics;
      startingCapture = true;
      if (audioEngine === "rnaa-pcm") {
        await player.startCapture();
      } else {
        await audioStreamRef.current.start();
      }
      startingCapture = false;
      startInFlightRef.current = false;
      setPhase("listening");
      setStatus(describeMessage("voice:conversation.status.listening"));
      onSessionStarted?.(ready.profile_id);
    } catch (cause) {
      try {
        audioStreamRef.current.stop();
      } catch {
        // Capture may not have started.
      }
      const releaseHaptics = releaseSessionHaptics;
      if (captureHapticsRef.current === releaseHaptics)
        captureHapticsRef.current = null;
      client.disconnect();
      void closeConversationAudioSession(
        player,
        "voice.conversation.failed_start_cleanup",
      ).finally(() => releaseHaptics?.());
      if (clientRef.current === client) clientRef.current = null;
      if (playerRef.current === player) playerRef.current = null;
      startInFlightRef.current = false;
      if (mountedRef.current && sessionGenerationRef.current === generation) {
        usage.reportFailure("realtime_conversation", cause);
        setConnectionState("disconnected");
        setPhase("error");
        setError(
          getMobileActionFailureFeedback(
            cause,
            {
              titleDescriptor: describeMessage(
                startingCapture
                  ? "voice:conversation.errors.microphoneUnavailableTitle"
                  : "voice:conversation.errors.notStartedTitle",
              ),
              messageDescriptor: describeMessage(
                startingCapture
                  ? "voice:conversation.errors.microphoneUnavailableMessage"
                  : "voice:conversation.errors.notStartedMessage",
              ),
            },
            { operation: "voice.conversation.start" },
          ).messageDescriptor,
        );
        setStatus(describeMessage("voice:conversation.status.notStarted"));
      }
    }
  };

  const interrupt = () => {
    clientRef.current?.interrupt();
    playerRef.current?.clearOutput();
    setStatus(describeMessage("voice:conversation.status.stoppingResponse"));
  };

  const openMicrophoneSettings = async () => {
    try {
      await Linking.openSettings();
    } catch (cause) {
      setError(
        getMobileActionFailureFeedback(
          cause,
          {
            titleDescriptor: describeMessage(
              "voice:conversation.errors.settingsUnavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "voice:conversation.errors.settingsUnavailableMessage",
            ),
          },
          { operation: "voice.microphone_permission.open_settings" },
        ).messageDescriptor,
      );
    }
  };

  const connected = connectionState === "ready";
  const responseActive = clientRef.current?.responseId != null;

  return (
    <View style={themedStyles.card} testID="mobile-realtime-conversation-panel">
      <View style={themedStyles.headingRow}>
        <AudioLines size={18} color={colors.status.success} />
        <View style={themedStyles.headingCopy}>
          <Text style={themedStyles.heading}>{resolvedTitle}</Text>
          <Text style={themedStyles.caption}>{resolvedCaption}</Text>
        </View>
        <View
          style={[themedStyles.badge, connected && themedStyles.badgeReady]}
        >
          <Text style={themedStyles.badgeText}>
            {t(
              phase === "idle"
                ? "voice:conversation.badges.ready"
                : phase === "responding"
                  ? "voice:conversation.badges.responding"
                  : phase === "stopping"
                    ? "voice:conversation.badges.stopping"
                    : phase === "error"
                      ? "voice:conversation.badges.needsAttention"
                      : phase === "connecting"
                        ? "voice:conversation.badges.connecting"
                        : "voice:conversation.badges.listening",
            )}
          </Text>
        </View>
      </View>

      {showAudioEngineSelector ? (
        <>
          <Text style={themedStyles.label}>
            {t("voice:conversation.audioMode")}
          </Text>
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
                  accessibilityLabel={t(
                    "voice:audioEngines.useConversationA11y",
                    { engine: engineLabel },
                  )}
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
                  testID={`conversation-engine-${engine.id}`}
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
        </>
      ) : null}

      {showInstruction ? (
        <>
          <Text style={themedStyles.label}>
            {t("voice:conversation.instructions")}
          </Text>
          <TextInput
            accessibilityLabel={t("voice:conversation.instructions")}
            editable={!connected && connectionState !== "connecting"}
            multiline
            onChangeText={setInstruction}
            style={themedStyles.textInput}
            value={instruction}
          />
        </>
      ) : null}

      <View style={themedStyles.meterRow}>
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={t("voice:conversation.microphoneLevel")}
          accessibilityValue={{
            min: 0,
            max: 100,
            now: Math.round(microphoneLevel * 100),
          }}
          style={themedStyles.meterTrack}
        >
          <View
            style={[
              themedStyles.meterFill,
              { width: `${Math.max(2, microphoneLevel * 100)}%` },
            ]}
          />
        </View>
        <Text style={themedStyles.metric}>
          {t(
            outputBytes > 0 && playing
              ? "voice:conversation.microphoneMetricResponsePlaying"
              : outputBytes > 0
                ? "voice:conversation.microphoneMetricResponse"
                : playing
                  ? "voice:conversation.microphoneMetricPlaying"
                  : "voice:conversation.microphoneMetric",
            {
              level: formatter.formatNumber(microphoneLevel, {
                style: "percent",
                maximumFractionDigits: 0,
              }),
            },
          )}
        </Text>
      </View>

      <View style={themedStyles.buttonRow}>
        {!connected ? (
          usage.isEnabled("realtime_conversation") ? (
            <ActionButton
              disabled={
                disabled ||
                !usage.canGenerate("realtime_conversation") ||
                connectionState !== "disconnected"
              }
              icon={
                connectionState === "connecting" ? (
                  <ActivityIndicator size="small" color={colors.text.inverse} />
                ) : (
                  <Mic size={16} color={colors.text.inverse} />
                )
              }
              label={resolvedStartLabel}
              onPress={() => void startSession()}
              primary
              testID="conversation-start"
            />
          ) : (
            <Text style={themedStyles.status}>
              {t("settings:usage.notOffered")}
            </Text>
          )
        ) : (
          <ActionButton
            icon={<MicOff size={16} color={colors.text.primary} />}
            label={t("voice:conversation.stopSession")}
            onPress={() => {
              const current = authService.captureRuntimeGuard();
              void stopSession().then(() => {
                playMobileHaptic(
                  "confirm",
                  () =>
                    current() &&
                    mountedRef.current &&
                    !clientRef.current &&
                    !startInFlightRef.current,
                );
              });
            }}
            testID="conversation-stop"
          />
        )}
        <ActionButton
          destructive
          disabled={disabled || !connected || !responseActive}
          icon={<Pause size={16} color={colors.status.error} />}
          label={t("voice:conversation.interruptResponse")}
          onPress={interrupt}
          testID="conversation-interrupt"
        />
      </View>

      <Text accessibilityLiveRegion="polite" style={themedStyles.status}>
        {formatMessage(status)}
      </Text>
      {error ? (
        <>
          <Text
            accessibilityLiveRegion="assertive"
            accessibilityRole="alert"
            style={themedStyles.error}
          >
            {formatMessage(error)}
          </Text>
          {microphonePermissionDenied ? (
            <Pressable
              accessibilityLabel={t("voice:conversation.openSettings")}
              accessibilityRole="button"
              onPress={() => void openMicrophoneSettings()}
              style={themedStyles.settingsButton}
            >
              <Text style={themedStyles.settingsButtonText}>
                {t("voice:conversation.openSettings")}
              </Text>
            </Pressable>
          ) : null}
        </>
      ) : null}

      <View style={themedStyles.transcriptArea}>
        <View style={themedStyles.transcriptHeadingRow}>
          <Radio size={13} color={colors.text.muted} />
          <Text style={themedStyles.transcriptHeading}>
            {t("voice:conversation.liveTranscripts")}
          </Text>
        </View>
        {visibleTranscripts.length ? (
          visibleTranscripts.map((row) => (
            <View
              key={row.id}
              style={[
                themedStyles.transcriptRow,
                row.role === "assistant" && themedStyles.assistantTranscript,
              ]}
            >
              <Text style={themedStyles.transcriptRole}>
                {t(
                  row.role === "assistant"
                    ? "voice:conversation.roles.assistant"
                    : "voice:conversation.roles.user",
                )}
              </Text>
              <Text style={themedStyles.transcriptText}>{row.text || "…"}</Text>
              {!row.final ? (
                <Text style={themedStyles.partial}>
                  {t("voice:conversation.live")}
                </Text>
              ) : null}
            </View>
          ))
        ) : (
          <Text style={themedStyles.emptyTranscript}>
            {t("voice:conversation.emptyTranscript")}
          </Text>
        )}
      </View>
    </View>
  );
}

async function closeConversationAudioSession(
  player: RealtimeVoiceAudioSession | null,
  operation: string,
): Promise<void> {
  try {
    await player?.close();
  } catch (cause) {
    reportMobileActionFailure(cause, { operation });
  }
}

function ActionButton({
  destructive = false,
  disabled = false,
  icon,
  label,
  onPress,
  primary = false,
  testID,
}: {
  destructive?: boolean;
  disabled?: boolean;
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

export function updateTranscripts(
  current: TranscriptRow[],
  event: ConversationTranscriptEvent,
): TranscriptRow[] {
  const existingIndex = current.findIndex(
    (row) => row.id === event.transcript_id,
  );
  if (event.type === "transcript.done" && event.status === "discarded")
    return current.filter((row) => row.id !== event.transcript_id);
  const final = event.type === "transcript.done";
  const nextText = final
    ? event.text
    : `${existingIndex >= 0 ? current[existingIndex].text : ""}${event.text}`;
  const nextRow: TranscriptRow = {
    id: event.transcript_id,
    role: event.role,
    text: nextText,
    final,
  };
  if (existingIndex < 0) return [...current, nextRow].slice(-12);
  return current.map((row, index) => (index === existingIndex ? nextRow : row));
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
  textInput: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 10,
    borderWidth: 1,
    color: colors.text.primary,
    fontSize: 12,
    minHeight: 80,
    padding: 11,
    textAlignVertical: "top",
  },
  meterRow: { marginTop: 13 },
  meterTrack: {
    backgroundColor: colors.surface.canvas,
    borderRadius: 999,
    height: 6,
    overflow: "hidden",
  },
  meterFill: {
    backgroundColor: colors.status.success,
    borderRadius: 999,
    height: 6,
  },
  metric: { color: colors.text.muted, fontSize: 10, marginTop: 6 },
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
  status: {
    color: colors.text.secondary,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 11,
  },
  error: { color: colors.status.error, fontSize: 11, marginTop: 7 },
  settingsButton: {
    alignSelf: "flex-start",
    borderColor: colors.border.default,
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  settingsButtonText: {
    color: colors.text.primary,
    fontSize: 12,
    fontWeight: "600",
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
  transcriptArea: {
    backgroundColor: colors.surface.canvas,
    borderColor: colors.border.default,
    borderRadius: 10,
    borderWidth: 1,
    gap: 7,
    marginTop: 13,
    padding: 10,
  },
  transcriptHeadingRow: { alignItems: "center", flexDirection: "row", gap: 6 },
  transcriptHeading: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  transcriptRow: {
    backgroundColor: rgbaToken(colors.status.infoRgb, 0.07),
    borderRadius: 8,
    padding: 9,
  },
  assistantTranscript: {
    backgroundColor: rgbaToken(colors.status.successRgb, 0.07),
  },
  transcriptRole: {
    color: colors.text.muted,
    fontSize: 9,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  transcriptText: {
    color: colors.text.primary,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 2,
  },
  partial: { color: colors.status.info, fontSize: 9, marginTop: 3 },
  emptyTranscript: {
    color: colors.text.muted,
    fontSize: 11,
    lineHeight: 16,
  },
}));
