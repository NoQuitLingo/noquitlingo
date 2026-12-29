import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Pressable } from "react-native-gesture-handler";
import {
  Camera,
  ChevronRight,
  MessageCircle,
  Mic,
  MicOff,
  Pause,
  PhoneOff,
  Play,
  Video,
  Volume1,
  Volume2,
  VolumeX,
  type LucideIcon,
} from "lucide-react-native";
import { useI18n } from "@noquitlingo/i18n/react";
import type {
  AssistantController,
  AssistantMessageInputProps,
  View as AssistantView,
} from "@noquitlingo/shared/assistant";
import { useDockedPlayback } from "../../../lib/mobileWindowInsets";
import { rgbaToken } from "../../../styles/tokens";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import {
  AssistantDockGesture,
  AssistantMicDot,
} from "./AssistantFloatingAction";

const layout = StyleSheet.create({
  target: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  disk: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  pressed: { opacity: 0.68 },
  wrap: { flexWrap: "wrap" },
  status: {
    flexShrink: 1,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
});
const themed = createThemedStyles(({ colors }) => ({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    padding: 3,
    borderRadius: 28,
    borderCurve: "continuous",
    borderColor: colors.border.strong,
    borderWidth: 1,
    backgroundColor: colors.surface.raised,
    boxShadow: `0px 5px 18px ${rgbaToken(colors.overlay.scrimRgb, 0.22)}`,
  },
  caption: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "500",
    flexShrink: 1,
  },
  transcript: {
    maxWidth: 340,
    flexShrink: 1,
    borderRadius: 18,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.subtle,
    borderWidth: 1,
  },
  reply: {
    color: colors.text.primary,
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  idle: { backgroundColor: colors.surface.raised },
  selected: { backgroundColor: colors.action.secondaryBg },
  active: { backgroundColor: colors.status.successContainer },
  hangup: { backgroundColor: colors.action.destructiveBg },
}));

/** A short preview of incoming speech, not a second conversation history. */
export function AssistantCallCaption({
  controller,
}: {
  controller: AssistantController;
}) {
  const styles = useThemedStyles(themed);
  const reply = useSyncExternalStore(controller.subscribe, () => {
    const last = controller
      .get()
      .timeline.findLast((entry) => entry.kind === "message");
    return last?.role === "assistant" && last.text.trim() ? last : null;
  });
  // Don't replay a private caption on another page or when closing chat.
  // Streaming deltas replace a message object without changing its ID.
  const [seenId, setSeenId] = useState(reply?.id);
  useEffect(() => {
    if (!reply || reply.id === seenId) return;
    const timer = setTimeout(() => setSeenId(reply.id), 6000);
    return () => clearTimeout(timer);
  }, [reply, seenId]);
  if (!reply || reply.id === seenId) return null;
  return (
    <View
      pointerEvents="none"
      style={styles.transcript}
      testID="live-assistant-caption"
    >
      <Text style={styles.reply} numberOfLines={3}>
        {reply.text}
      </Text>
    </View>
  );
}

function Control({
  children,
  icon: Icon,
  label,
  onPress,
  tone,
  busy,
  expanded,
}: {
  children?: ReactNode;
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  tone?: "selected" | "active" | "hangup" | "dimmed";
  busy?: boolean;
  expanded?: boolean;
}) {
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(themed);
  const color =
    tone === "hangup"
      ? colors.action.destructiveFg
      : tone === "active"
        ? colors.status.success
        : tone === "dimmed"
          ? colors.text.muted
          : colors.text.primary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, expanded }}
      onPress={onPress}
      style={layout.target}
    >
      {({ pressed }) => (
        <View
          style={[
            layout.disk,
            styles[tone && tone !== "dimmed" ? tone : "idle"],
            pressed && layout.pressed,
          ]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={color} />
          ) : (
            <Icon size={20} color={color} />
          )}
          {children}
        </View>
      )}
    </Pressable>
  );
}

export function AssistantCallControls({
  state,
  status,
  motion,
  speaker,
  messages,
  outputMute,
  onOutputMute,
  onSpeaker,
  onMic,
  onCamera,
  onMessages,
  onMinimize,
  onEnd,
}: {
  state: AssistantView;
  status: string;
  motion: boolean;
  speaker: boolean | null;
  messages: boolean;
  outputMute: AssistantMessageInputProps["mute"];
  onOutputMute: () => void;
  onSpeaker: () => void;
  onMic: () => void;
  onCamera: () => void;
  onMessages?: () => void;
  onMinimize: () => void;
  onEnd: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(themed);
  const playback = useDockedPlayback();
  const ready = state.state === "ready";
  return (
    <AssistantDockGesture folded={false} motion={motion} onChange={onMinimize}>
      <View
        testID="live-assistant-controls"
        style={[styles.bar, ready && layout.wrap]}
        onAccessibilityEscape={onMinimize}
      >
        {ready ? (
          <>
            {playback && (
              <Control
                icon={playback.playing ? Pause : Play}
                label={t(
                  playback.playing
                    ? "player:actions.pauseAudio"
                    : "player:actions.playAudio",
                )}
                onPress={playback.toggle}
              />
            )}
            {onMessages && (
              <Control
                icon={MessageCircle}
                label={t("settings:liveAssistant.message")}
                tone={messages ? "selected" : undefined}
                expanded={messages}
                onPress={onMessages}
              />
            )}
            {speaker !== null && (
              <Control
                icon={Volume2}
                label={t(
                  speaker
                    ? "settings:liveAssistant.useEarpiece"
                    : "settings:liveAssistant.useSpeaker",
                )}
                tone={speaker ? "active" : "dimmed"}
                onPress={onSpeaker}
              />
            )}
            {outputMute && (
              <Control
                icon={outputMute.muted ? VolumeX : Volume1}
                label={outputMute.label}
                tone={outputMute.muted ? "selected" : undefined}
                onPress={onOutputMute}
              />
            )}
            <Control
              icon={state.mic ? Mic : MicOff}
              label={t(
                state.micStarting
                  ? "settings:liveAssistant.cancelMic"
                  : state.mic
                    ? "settings:liveAssistant.disableMic"
                    : "settings:liveAssistant.enableMic",
              )}
              tone={state.mic ? "active" : "selected"}
              busy={state.micStarting}
              onPress={onMic}
            >
              {state.mic && <AssistantMicDot motion={motion} />}
            </Control>
            {state.cameraLimits && (
              <Control
                icon={state.cameraSharing ? Video : Camera}
                label={
                  state.cameraSharing
                    ? t("settings:liveAssistant.stopCamera")
                    : state.camera
                      ? t("settings:liveAssistant.cancelCamera")
                      : t("settings:liveAssistant.shareCamera")
                }
                tone={state.cameraSharing ? "active" : undefined}
                busy={!!state.camera && !state.cameraSharing}
                onPress={onCamera}
              />
            )}
          </>
        ) : (
          <View style={layout.status}>
            <ActivityIndicator color={colors.text.primary} size="small" />
            <Text accessibilityLiveRegion="polite" style={styles.caption}>
              {status}
            </Text>
          </View>
        )}
        <Control
          icon={PhoneOff}
          label={t(
            ready
              ? "settings:liveAssistant.end"
              : "settings:liveAssistant.cancelConnection",
          )}
          tone="hangup"
          onPress={onEnd}
        />
        <Control
          icon={ChevronRight}
          label={t("settings:liveAssistant.minimize")}
          onPress={onMinimize}
        />
      </View>
    </AssistantDockGesture>
  );
}
