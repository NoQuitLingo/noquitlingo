import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Image } from "expo-image";
import {
  Clock,
  Mic,
  MicOff,
  Phone,
  Video,
  VideoOff,
  Volume1,
  Volume2,
  VolumeX,
  type LucideIcon,
} from "lucide-react-native";
import { useRouter } from "expo-router";
import { useSettingsStore } from "@lumoralingo/store";
import { useI18n } from "@lumoralingo/i18n/react";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import {
  type AssistantMessageInputProps,
  assistantName,
  useAssistantConnect,
  cameraGroupLabel,
  cameraPreviewHint,
  frameLabel,
  labCallControls,
  type AssistantLesson,
  messageLabel,
  useAssistantHistoryScroll,
  type AssistantController,
  type CameraGroup,
  type ToolUse,
  type View as AssistantView,
} from "@lumoralingo/shared/assistant";
import { LessonWorkbench } from "./LessonWorkbench";
import { HeaderBackButton } from "../../../components/ui/HeaderBackButton";
import { IconButton } from "../../../components/ui/IconButton";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { rgbaToken } from "../../../styles/tokens";
import { SettingsActionButton } from "../../settings/ExpoSettingsControls";

export const AssistantToolRow = memo(function AssistantToolRow({
  tool,
  onInspect,
}: {
  tool: ToolUse;
  onInspect(): void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityHint={t("settings:liveAssistant.lab.toolHint")}
        onPress={() => {
          if (!expanded) onInspect();
          setExpanded(!expanded);
        }}
        className="min-h-11 flex-row items-center gap-2"
      >
        <Text className="text-text-muted">{expanded ? "▾" : "▸"}</Text>
        <Text className="flex-shrink font-mono text-sm text-text-primary">
          {tool.name}
        </Text>
        <Text className="text-xs text-text-secondary">
          {tool.output?.status ?? t("aui:stream.activityStatuses.running")}
        </Text>
      </Pressable>
      {expanded && (
        <View className="gap-1 pb-2">
          <Text className="font-semibold text-text-secondary">
            {t("settings:liveAssistant.lab.input")}
          </Text>
          <Text selectable className="font-mono text-xs text-text-primary">
            {tool.input === undefined
              ? t("settings:liveAssistant.lab.missingInput")
              : JSON.stringify(tool.input, null, 2)}
          </Text>
          <Text className="font-semibold text-text-secondary">
            {t("settings:liveAssistant.lab.output")}
          </Text>
          <Text selectable className="font-mono text-xs text-text-primary">
            {tool.output === undefined
              ? t("settings:liveAssistant.lab.waiting")
              : JSON.stringify(tool.output, null, 2)}
          </Text>
        </View>
      )}
    </View>
  );
});

const FrameRow = memo(function FrameRow({
  group,
  onInspect,
}: {
  group: CameraGroup;
  onInspect(): void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [fitWidth, setFitWidth] = useState(false);
  const { scale } = useWindowDimensions();
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityHint={t("settings:liveAssistant.lab.framesHint")}
        onPress={() => {
          if (!expanded) onInspect();
          setExpanded(!expanded);
        }}
        className="min-h-11 flex-row items-center gap-2"
      >
        <Text className="text-text-muted">{expanded ? "▾" : "▸"}</Text>
        <Text className="flex-shrink text-sm text-text-primary">
          {cameraGroupLabel(group)}
        </Text>
      </Pressable>
      {expanded && (
        <View className="gap-2">
          {group.frames.some((f) => f.preview) && (
            <View className="items-start gap-1">
              <SettingsActionButton
                size="sm"
                label={t(
                  fitWidth
                    ? "settings:liveAssistant.lab.actualSize"
                    : "content:pdf.fitWidth",
                )}
                onPress={() => setFitWidth(!fitWidth)}
              />
              <Text className="text-xs text-text-secondary">
                {cameraPreviewHint}
              </Text>
            </View>
          )}
          {group.count > group.frames.length && (
            <Text className="text-xs text-text-secondary">
              {t("settings:liveAssistant.lab.latestFrames", {
                total: group.frames.length,
              })}
            </Text>
          )}
          {group.frames.map((f) => (
            <View key={f.id} className="gap-1">
              <Text className="text-xs text-text-secondary">
                {frameLabel(f)}
              </Text>
              {f.preview && (
                <Image
                  source={{ uri: f.preview }}
                  cachePolicy="none"
                  contentFit="contain"
                  accessibilityLabel={t("settings:liveAssistant.lab.frame", {
                    width: f.width,
                    height: f.height,
                  })}
                  style={{
                    width: fitWidth ? "100%" : f.width / scale,
                    maxWidth: "100%",
                    aspectRatio: f.width / f.height,
                  }}
                />
              )}
            </View>
          ))}
          {group.frames.some((f) => !f.preview) && (
            <Text className="text-xs text-text-secondary">
              {t("settings:liveAssistant.lab.previewLimit")}
            </Text>
          )}
        </View>
      )}
    </View>
  );
});

const layout = StyleSheet.create({
  floatingHistory: {
    position: "absolute",
    left: 12,
    right: 12,
    bottom: 12,
    maxWidth: 512,
    maxHeight: "45%",
  },
  floatingScroll: { flexGrow: 0, flexShrink: 1 },
  callButton: { width: 48, height: 48, borderRadius: 24, borderWidth: 0 },
  connectButton: {
    minHeight: 48,
    width: "100%",
    maxWidth: 360,
    borderRadius: 24,
  },
  receiver: { transform: [{ rotate: "135deg" }] },
  pendingBadge: {
    position: "absolute",
    right: -5,
    bottom: -4,
    borderRadius: 8,
  },
});

function CallButton({
  label,
  icon: Icon,
  active,
  busy,
  disabled,
  hangUp,
  onPress,
}: {
  label: string;
  icon: LucideIcon;
  active?: boolean;
  busy?: boolean;
  disabled?: boolean;
  hangUp?: boolean;
  onPress(): void;
}) {
  const {
    colors: { action },
  } = useMobileTheme();
  const tone = hangUp ? "destructive" : active ? "primary" : "secondary";
  const backgroundColor = action[`${tone}Bg`],
    color = action[`${tone}Fg`];
  return (
    <IconButton
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      busy={busy}
      className="active:opacity-70"
      style={[layout.callButton, { backgroundColor }]}
      icon={
        <View style={hangUp ? layout.receiver : undefined}>
          <Icon size={22} color={color} />
          {busy && (
            <View style={[layout.pendingBadge, { backgroundColor }]}>
              <Clock size={14} color={color} />
            </View>
          )}
        </View>
      }
    />
  );
}

function HistoryPane({
  floating,
  lesson,
  controller,
}: {
  floating: boolean;
  lesson: AssistantLesson;
  controller: AssistantController;
}) {
  const { t } = useI18n();
  const state = useSyncExternalStore(controller.subscribe, controller.get);
  const { surfaces } = useMobileTheme();
  const scroll = useRef<ScrollView>(null);
  useEffect(() => {
    if (state.state === "idle")
      scroll.current?.scrollTo({ y: 0, animated: false });
  }, [state.state]);
  const viewport = useRef({ contentHeight: 0, viewportHeight: 0, offsetY: 0 });
  const hasRows = state.timeline.length > 0;
  const toEnd = useCallback(
    () => scroll.current?.scrollToEnd({ animated: false }),
    [],
  );
  const { measure, inspect, jumpToLatest, showJump } =
    useAssistantHistoryScroll(hasRows && state.state !== "idle", toEnd);
  const onScroll = ({
    nativeEvent,
  }: NativeSyntheticEvent<NativeScrollEvent>) => {
    viewport.current = {
      contentHeight: nativeEvent.contentSize.height,
      viewportHeight: nativeEvent.layoutMeasurement.height,
      offsetY: nativeEvent.contentOffset.y,
    };
    measure("scroll", viewport.current);
  };

  return (
    <View
      className={
        floating
          ? "min-h-0 overflow-hidden rounded-2xl border"
          : "min-h-0 flex-1"
      }
      style={
        floating ? [layout.floatingHistory, surfaces.softGlassCard] : undefined
      }
    >
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        testID="assistant-lab-history"
        className={floating ? undefined : "flex-1"}
        style={floating ? layout.floatingScroll : undefined}
        contentContainerStyle={{ padding: floating ? 12 : 16, gap: 8 }}
        onScroll={onScroll}
        scrollEventThrottle={16}
        onScrollEndDrag={onScroll}
        onMomentumScrollEnd={onScroll}
        onContentSizeChange={(_, height) => {
          viewport.current.contentHeight = height;
          measure("layout", viewport.current);
        }}
        onLayout={({ nativeEvent }) => {
          viewport.current.viewportHeight = nativeEvent.layout.height;
          measure("layout", viewport.current);
        }}
      >
        <LessonWorkbench owner={lesson} controller={controller} state={state} />
        {hasRows && (
          <View className="gap-3">
            <Text
              accessibilityRole="header"
              className="text-lg font-bold text-text-primary"
            >
              {t("learning:practice.tabs.conversation")}
            </Text>
            {state.timeline.map((entry) =>
              entry.kind === "message" ? (
                <View key={`message:${entry.id}`}>
                  <Text className="text-sm font-semibold text-text-secondary">
                    {messageLabel(entry)}
                  </Text>
                  {!!entry.text && (
                    <Text selectable className="text-text-primary">
                      {entry.text}
                    </Text>
                  )}
                </View>
              ) : entry.kind === "camera" ? (
                <FrameRow
                  key={`camera:${entry.id}`}
                  group={entry}
                  onInspect={inspect}
                />
              ) : (
                <AssistantToolRow
                  key={`tool:${entry.id}`}
                  tool={entry}
                  onInspect={inspect}
                />
              ),
            )}
          </View>
        )}
      </ScrollView>
      {showJump && (
        <View
          pointerEvents="box-none"
          className="absolute inset-x-0 bottom-2 items-center"
        >
          <SettingsActionButton
            size="sm"
            label={t("settings:liveAssistant.lab.latestMessage")}
            onPress={jumpToLatest}
          />
        </View>
      )}
    </View>
  );
}

export function AssistantMessageInput({
  controller,
  label,
  pending,
  canInterrupt,
  mute,
}: AssistantMessageInputProps) {
  const { t } = useI18n();
  const [message, setMessage] = useState("");
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const send = () => {
    if (controller.sendText(message)) setMessage("");
  };
  return (
    <View className="w-full flex-row items-center gap-2">
      <TextInput
        accessibilityLabel={label}
        placeholder={label}
        style={nativeWindFallbacks.borderDefault}
        className="min-h-11 min-w-0 flex-1 rounded-lg border border-border-default bg-surface-canvas px-3 text-text-primary"
        placeholderTextColor={colors.text.secondary}
        maxLength={2048}
        value={message}
        onChangeText={setMessage}
        returnKeyType="send"
        onSubmitEditing={send}
      />
      {mute && (
        <CallButton
          label={mute.label}
          icon={mute.muted ? VolumeX : Volume1}
          onPress={() => controller.toggleOutputMute()}
        />
      )}
      {canInterrupt ? (
        <SettingsActionButton
          size="sm"
          label={t("voice:lab.interactiveWeb.interrupt")}
          onPress={() => controller.interrupt()}
        />
      ) : (
        <SettingsActionButton
          size="sm"
          label={t("learning:practice.conversation.send")}
          disabled={pending || !message.trim()}
          onPress={send}
        />
      )}
    </View>
  );
}

const callStyles = createThemedStyles(({ colors }) => ({
  cameraHeader: { backgroundColor: rgbaToken(colors.surface.cardRgb, 0.9) },
}));

export function AssistantLabControls({
  controller,
  lesson,
  state,
  speakerActive,
  onToggleSpeaker,
  onBack,
  children,
}: {
  controller: AssistantController;
  lesson: AssistantLesson;
  state: Omit<AssistantView, "timeline">;
  speakerActive: boolean | null;
  onToggleSpeaker?(): void;
  onBack(): void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const { nativeWindFallbacks } = useMobileTheme();
  const themedStyles = useThemedStyles(callStyles);
  const ready = state.state === "ready";
  const camera = ready && !!state.camera;
  const call = labCallControls(state, true, t);
  const router = useRouter();
  const savedProvider = useSettingsStore((s) => s.liveAssistantProvider);
  const connect = useAssistantConnect(
    controller,
    {
      cache: getMobileClientCache(),
      enabled: state.state === "idle",
      savedProvider,
    },
    () => router.push("/settings/preferences"),
  );
  const provider = assistantName(connect.selectedProvider);
  return (
    <View
      className="flex-1 bg-surface-canvas"
      style={{
        paddingTop: insets.top,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <View className="relative min-h-0 flex-1 overflow-hidden">
        {camera && (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            {children}
          </View>
        )}
        <View
          className="mx-2 mt-1 shrink-0 flex-row items-center self-start rounded-full"
          style={camera && themedStyles.cameraHeader}
        >
          <HeaderBackButton
            accessibilityLabel={t("common:actions.back")}
            onPress={onBack}
          />
          {!!call.status && (
            <Text
              accessibilityLiveRegion="polite"
              className="shrink pe-3 text-sm font-semibold text-text-secondary"
            >
              {call.status}
            </Text>
          )}
        </View>
        <HistoryPane
          lesson={lesson}
          controller={controller}
          floating={camera}
        />
      </View>
      <View
        testID="assistant-lab-session-controls"
        className="shrink-0 items-center gap-2 border-t border-border-default bg-surface-card px-4 pt-2"
        style={[
          nativeWindFallbacks.borderTopDefault,
          { paddingBottom: Math.max(8, insets.bottom) },
        ]}
      >
        {ready && (
          <AssistantMessageInput controller={controller} {...call.input} />
        )}
        {state.state === "idle" && connect.canConnect && (
          <SettingsActionButton
            size="sm"
            label={t("settings:liveAssistant.lab.connectWithoutMic", {
              provider,
            })}
            onPress={() => connect.start()}
          />
        )}
        {ready && call.camera.visible && call.camera.disabled && (
          <Text className="text-center text-sm text-text-secondary">
            {t("settings:liveAssistant.lab.cameraSetup")}
          </Text>
        )}
        {state.state === "idle" ? (
          <SettingsActionButton
            variant="primary"
            style={layout.connectButton}
            label={
              connect.canConnect
                ? t("settings:liveAssistant.lab.connectWithMic", { provider })
                : connect.label
            }
            disabled={connect.disabled}
            onPress={() => connect.start(true)}
          />
        ) : (
          <View className="w-full flex-row flex-wrap items-center justify-center gap-4">
            {onToggleSpeaker && (
              <CallButton
                label={t(
                  speakerActive
                    ? "settings:liveAssistant.useEarpiece"
                    : "settings:liveAssistant.useSpeaker",
                )}
                icon={Volume2}
                active={speakerActive === true}
                disabled={!ready || speakerActive === null}
                onPress={onToggleSpeaker}
              />
            )}
            <CallButton
              {...call.mic}
              icon={call.mic.active ? Mic : MicOff}
              onPress={() =>
                state.mic || state.micStarting
                  ? controller.micOff()
                  : void controller.micOn()
              }
            />
            {call.camera.visible && (
              <CallButton
                {...call.camera}
                icon={call.camera.active ? Video : VideoOff}
                onPress={() =>
                  state.camera ? controller.cameraOff() : controller.cameraOn()
                }
              />
            )}
            <CallButton
              label={call.hangUpLabel}
              icon={Phone}
              hangUp
              onPress={() => controller.stop()}
            />
          </View>
        )}
      </View>
    </View>
  );
}
