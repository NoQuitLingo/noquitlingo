import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  AppState,
  I18nManager,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type KeyboardEvent,
  type LayoutChangeEvent,
} from "react-native";
import { requireOptionalNativeModule } from "expo";
import { Link, useGlobalSearchParams, useRouter } from "expo-router";
import { authService } from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  ActivityAssistant,
  createAssistantLab,
  labCallControls,
  useAssistantConnect,
  type View as AssistantView,
  type Target,
} from "@lumoralingo/shared/assistant";
import { subscribeCurrentActivity } from "@lumoralingo/shared/current-activity";
import { PlayerDockViewport } from "../../../../modules/mini-player-edge";
import {
  getMiniPlayerDockPose,
  MINI_PLAYER_GUTTER,
  MINI_PLAYER_HEIGHT,
} from "../../../components/ui/miniPlayerDockGeometry";
import {
  getActiveNativeDialog,
  subscribeToNativeDialogs,
} from "../../../components/ui/nativeDialog";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { subscribeToNativePresentations } from "../../../components/ui/nativePresentation";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import {
  getSafeSidePadding,
  useMiniPlayerHeight,
  useMobileOverlayLayout,
  useMobileWindowFrame,
  useUploadClearance,
} from "../../../lib/mobileWindowInsets";
import { getApiBaseUrl } from "../../../lib/platform-init";
import { shouldHideGlobalPlayerBar } from "../../../navigation/routes";
import { rgbaToken } from "../../../styles/tokens";
import { createThemedStyles } from "../../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { SettingsActionButton } from "../../settings/ExpoSettingsControls";
import {
  AssistantMessageInput,
  AssistantToolRow,
} from "../components/AssistantLabControls";
import { AssistantCallLight } from "../components/AssistantCallLight";
import {
  AssistantCallCaption,
  AssistantCallControls,
} from "../components/AssistantCallOverlay";
import {
  AssistantFloatingAction,
  useAssistantMotion,
} from "../components/AssistantFloatingAction";
import { MobileLabAudio } from "../components/MobileLabAudio";
import { readMobileAssistantTools } from "../mobileAssistantToolSelection";
import {
  ReportAssistantSettingsDock,
  useMobileAssistantTextChat,
  type MobileAssistantSurface,
} from "../mobileLiveAssistantEntry";

const layout = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFill, zIndex: 70 },
  dock: { flex: 1, gap: 8, alignItems: "center", justifyContent: "flex-end" },
  edge: { alignItems: I18nManager.isRTL ? "flex-start" : "flex-end" },
  // Keep the controls anchored; grow the chat toward the centre of the page.
  top: { flexDirection: "column-reverse" },
  action: { maxWidth: "100%" },
  call: { alignItems: "center", gap: 8 },
  editing: { maxHeight: "100%" },
  history: { flexGrow: 0, flexShrink: 1 },
  historyContent: { gap: 8 },
  previewLoading: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
});
const stylesByTheme = createThemedStyles(({ colors }) => ({
  messages: {
    width: "100%",
    maxWidth: 376,
    maxHeight: "54%",
    flexShrink: 1,
    padding: 12,
    gap: 8,
    backgroundColor: colors.surface.card,
    borderColor: colors.border.subtle,
    borderWidth: 1,
    borderRadius: 20,
    borderCurve: "continuous",
    boxShadow: `0px 6px 22px ${rgbaToken(colors.overlay.scrimRgb, 0.17)}`,
  },
  title: { color: colors.text.primary, fontSize: 15, fontWeight: "600" },
  preview: {
    position: "absolute",
    overflow: "hidden",
    borderRadius: 16,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: colors.border.strong,
    backgroundColor: colors.surface.raised,
  },
}));

function assistantNotice(message: string) {
  showNativeNotice({ message, tone: "warning", dedupeKey: "live-assistant" });
}

// A reply can finish just as the next camera demand arrives. Only the
// ribbons need to render on that playback edge, not the dock or preview.
function CallLighting({
  audio,
  state,
  minimized,
  motion,
}: {
  audio: MobileLabAudio;
  state: AssistantView;
  minimized: boolean;
  motion: boolean;
}) {
  const playing = useSyncExternalStore(
    audio.playback.subscribe,
    audio.playback.get,
  );
  return (
    <AssistantCallLight
      phase={
        state.state !== "ready"
          ? "connecting"
          : playing && !state.outputMuted
            ? "replying"
            : state.mic
              ? "listening"
              : "quiet"
      }
      minimized={minimized}
      motion={motion}
    />
  );
}

export function MobileLiveAssistantHost({
  route,
  origin,
  scope,
  pathname,
  isTabScreen,
  focusLayout,
  surface,
  setSurface,
}: {
  route: string;
  origin: string;
  scope: string;
  pathname: string;
  isTabScreen: boolean;
  focusLayout: boolean;
  surface: MobileAssistantSurface;
  setSurface: (surface: MobileAssistantSurface) => void;
}) {
  const { locale, t, formatter } = useI18n();
  const router = useRouter();
  const { review_workspace } = useGlobalSearchParams<{
    review_workspace?: string | string[];
  }>();
  const input = useRef({ locale, route, router, t });
  input.current = { locale, route, router, t };
  const [report, setReport] = useState<{
    target: Extract<Target, { kind: "statistics" }>;
    seconds: number;
  } | null>(null);
  const [messages, setMessages] = useState(false);
  const [textChat] = useMobileAssistantTextChat(scope);
  const [speakerActive, setSpeakerActive] = useState<boolean | null>(null);
  const [audio] = useState(() => new MobileLabAudio(setSpeakerActive));
  const [cameraAvailable] = useState(
    () => !!requireOptionalNativeModule("ExpoCamera"),
  );
  const [controller] = useState(() => {
    const session = createAssistantLab({
      platform: "mobile",
      origin,
      currentOrigin: getApiBaseUrl,
      getToken: () => authService.getAccessToken(),
      cameraAvailable,
      liveAudio: audio,
      followNavigation: true,
      notice: assistantNotice,
      connectionNotice: (reason) => {
        const { t } = input.current;
        if (reason === "signIn") return t("auth:session.expired");
        if (reason === "rateLimited") return t("errors:rateLimited.message");
        if (reason === "connectionFailed")
          return t("voice:conversation.errors.notStartedMessage");
        return t(`settings:liveAssistant.${reason}`);
      },
      lesson: new ActivityAssistant(
        Platform.OS === "ios" ? "ios" : "android",
        () => input.current.locale,
        () => input.current.route,
        (target, seconds) => {
          if (target.kind === "passage") {
            session.cameraOff();
            setSurface("minimized");
            input.current.router.push({
              pathname: "/reading/[id]",
              params: {
                id: target.source_id,
                assistant_sentence: String(target.sentence_index),
                assistant_revision: target.revision,
              },
            });
          } else if (seconds !== undefined) {
            session.cameraOff();
            setReport({ target, seconds });
            setMessages(true);
            setSurface("call");
          }
        },
      ),
    });
    return session;
  });
  // Speech, transcripts and image receipts update history even with chat hidden.
  // Only the caption needs those updates; rebuilding the whole dock competes
  // with dispatching the opening camera frame and streaming the next mic packet.
  const getCallState = useMemo(() => {
    let previous: AssistantView | undefined;
    return () => {
      const next = controller.get();
      if (
        !previous ||
        (Object.keys(next) as (keyof AssistantView)[]).some(
          (key) => key !== "timeline" && next[key] !== previous?.[key],
        )
      )
        previous = { ...next, timeline: [] };
      return previous;
    };
  }, [controller]);
  const state = useSyncExternalStore(
    controller.subscribe,
    messages ? controller.get : getCallState,
  );
  const ready = state.state === "ready";
  const idle = state.state === "idle";
  const active = surface === "call" && !idle;
  const minimized = surface === "minimized" && !idle;
  // A failed/disconnected call must never leave a live-looking badge behind.
  const retry = idle && (surface === "call" || surface === "minimized");
  const trigger = surface === "trigger" || retry;
  const savedProvider = useSettingsStore((s) => s.liveAssistantProvider);
  const connect = useAssistantConnect(
    controller,
    {
      cache: getMobileClientCache(),
      savedProvider,
      // Folding keeps the current lookup; the passive shortcut never starts one.
      enabled: idle && (trigger || surface === "docked"),
    },
    () => {
      setSurface("closed");
      if (pathname === "/settings/beta")
        assistantNotice(t("settings:liveAssistant.chooseProvider"));
      else router.push("/settings/beta");
    },
  );
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(stylesByTheme);
  const motion = useAssistantMotion();
  const { width, height } = useMobileWindowFrame();
  const { insets, bottomOffset, tabBottom } =
    useMobileOverlayLayout(isTabScreen);
  const playerHeight = useMiniPlayerHeight();
  const uploadClearance = useUploadClearance();
  const [keyboardTop, setKeyboardTop] = useState(
    () => Keyboard.metrics()?.screenY,
  );
  const keyboardVisible = keyboardTop !== undefined;
  const playerVisible =
    playerHeight > 0 && !shouldHideGlobalPlayerBar(pathname, review_workspace);
  // Space the visible plates, not Android's transparent swipe target.
  const playerClearance = playerVisible ? playerHeight + MINI_PLAYER_GUTTER : 0;
  const folded = !trigger && !active;
  // Seven 48pt controls plus the pill's padding still fit on a 360pt phone.
  const sideGap = active ? 8 : 12;
  const pose = getMiniPlayerDockPose(
    width,
    MINI_PLAYER_HEIGHT,
    1,
    insets.left,
    insets.right,
    Platform.OS === "ios" ? 500 : undefined,
  );
  const visible = active || minimized || !keyboardVisible;
  // Reading has a lookup handle mid-screen and a Top button at the foot. The
  // full player and review own their transport at the bottom instead.
  const inReader = pathname.startsWith("/reading/");
  const reading = inReader && review_workspace !== "1";
  const top = focusLayout && !reading && !keyboardVisible;
  // The reader moves its Top button above both the upload and the player.
  const readerClearance = reading
    ? 52 + (playerVisible && uploadClearance ? 6 : 0)
    : 0;
  const dockBottom =
    bottomOffset + uploadClearance + playerClearance + readerClearance;
  // KeyboardAvoidingView already moves the dock by the covered part of the window.
  const bottom = keyboardVisible
    ? Math.max(8, dockBottom - Math.max(0, height - keyboardTop))
    : dockBottom;
  const reportDock = useContext(ReportAssistantSettingsDock);
  const reserveDock =
    /^\/settings(?:\/|$)/.test(pathname) && visible && !keyboardVisible;
  const measuredHeight = useRef(56);
  const [topActionHeight, setTopActionHeight] = useState(56);
  // The bottom dock grows upwards by itself. Only a top preview needs to
  // move when a caption appears or clears at the start of the next turn.
  const placeAction = useCallback(
    (height: number) => {
      if (top) setTopActionHeight(height);
      if (reserveDock) reportDock(bottom + height + 8);
    },
    [bottom, reportDock, reserveDock, top],
  );
  const measureAction = useCallback(
    (event: LayoutChangeEvent) => {
      measuredHeight.current = event.nativeEvent.layout.height;
      placeAction(measuredHeight.current);
    },
    [placeAction],
  );
  useLayoutEffect(() => {
    placeAction(measuredHeight.current);
    if (reserveDock) return () => reportDock(0);
  }, [placeAction, reportDock, reserveDock]);
  useEffect(() => {
    const update = (event: KeyboardEvent) =>
      setKeyboardTop(event.endCoordinates.screenY);
    const show = Keyboard.addListener("keyboardDidShow", update);
    const frame = Keyboard.addListener("keyboardDidChangeFrame", update);
    const hide = Keyboard.addListener("keyboardDidHide", () =>
      setKeyboardTop(undefined),
    );
    return () => {
      show.remove();
      frame.remove();
      hide.remove();
    };
  }, []);
  const scroll = useRef<ScrollView>(null);
  const end = useCallback(() => {
    controller.stop();
    setMessages(false);
    setReport(null);
    setSurface("closed");
  }, [controller, setSurface]);
  const minimize = useCallback(() => {
    if (controller.get().state === "idle") return;
    controller.cameraOff();
    setMessages(false);
    setSurface("minimized");
  }, [controller, setSurface]);
  useEffect(() => {
    const unsubscribe = subscribeCurrentActivity(controller.refreshScene);
    const retire = authService.subscribeRuntimeRetirement(end);
    const appState = AppState.addEventListener("change", (activity) => {
      if (activity === "active") return;
      const current = controller.get();
      // Use the same permission-sheet exceptions as the standalone Lab.
      if (
        activity === "inactive" &&
        (current.micStarting || (current.camera && !current.cameraSharing))
      )
        return;
      if (
        Platform.OS === "android" &&
        current.state === "connecting" &&
        current.micStarting
      )
        return;
      end();
    });
    return () => {
      appState.remove();
      unsubscribe();
      retire();
      controller.stop();
    };
  }, [controller, end]);
  useLayoutEffect(() => {
    // The call follows the page. The camera and message panel do not.
    controller.cameraOff();
    setMessages(false);
  }, [controller, pathname, reading]);
  useLayoutEffect(() => {
    if (!textChat) setMessages(false);
  }, [textChat]);
  useLayoutEffect(() => {
    if (!active || !ready || !state.cameraLimits || messages) return;
    const unsubscribe = subscribeToNativePresentations(() =>
      controller.cameraOff(),
    );
    const dialogs = subscribeToNativeDialogs(() => {
      if (getActiveNativeDialog()) controller.cameraOff();
    });
    const blur =
      Platform.OS === "android"
        ? AppState.addEventListener("blur", () => {
            if (controller.get().cameraSharing) controller.cameraOff();
          })
        : null;
    return () => {
      blur?.remove();
      unsubscribe();
      dialogs();
      controller.cameraOff();
    };
  }, [
    active,
    controller,
    messages,
    pathname,
    reading,
    ready,
    state.cameraLimits,
  ]);
  useEffect(controller.refreshScene, [controller, route]);

  const start = (withMicrophone: boolean) => {
    if (!withMicrophone && !textChat) return;
    if (
      AppState.currentState !== "active" ||
      controller.get().state !== "idle" ||
      connect.status === "loading"
    )
      return;
    if (connect.status === "error") {
      assistantNotice(t("voice:conversation.errors.notStartedMessage"));
      connect.retry();
      return;
    }
    if (connect.status === "ready" && !connect.hasProviders) {
      assistantNotice(t("settings:liveAssistant.callUnavailable"));
      connect.retry();
      return;
    }
    if (!connect.selectedProvider) {
      connect.start(withMicrophone);
      return;
    }
    controller.setSelection(readMobileAssistantTools(scope));
    setReport(null);
    setMessages(!withMicrophone);
    setSurface("call");
    connect.start(withMicrophone);
  };
  const toggleMic = () => {
    if (state.mic || state.micStarting) controller.micOff();
    else if (AppState.currentState === "active") void controller.micOn();
  };
  const speaker = Platform.OS === "ios" || state.mic ? speakerActive : null;
  const toggleSpeaker = () => {
    if (speaker == null || controller.get().state !== "ready") return;
    try {
      audio.setSpeakerEnabled(!speaker);
    } catch {
      assistantNotice(t("settings:liveAssistant.audioRouteFailed"));
    }
  };
  const toggleCamera = () => {
    if (state.camera) return controller.cameraOff();
    if (AppState.currentState !== "active" || getActiveNativeDialog()) return;
    if (!state.cameraLimits) {
      assistantNotice(
        t(
          cameraAvailable
            ? "settings:liveAssistant.cameraUnavailable"
            : "settings:liveAssistant.cameraMissingInApp",
        ),
      );
      return;
    }
    if (controller.get().cameraLimits !== state.cameraLimits) return;
    Keyboard.dismiss();
    setMessages(false);
    controller.cameraOn();
  };

  if (!visible) return null;
  const status = ready
    ? t("settings:liveAssistant.connected")
    : state.state === "reconnecting"
      ? t("settings:liveAssistant.reconnecting")
      : state.state === "recovering"
        ? t("settings:liveAssistant.recovering")
        : state.micStarting
          ? t("voice:conversation.status.requestingMicrophone")
          : t("settings:liveAssistant.connecting");
  const micLabel = t(
    state.mic
      ? "settings:liveAssistant.micOn"
      : state.micStarting
        ? "settings:liveAssistant.cancelMic"
        : "settings:liveAssistant.micOff",
  );
  const resumeLabel = t("settings:liveAssistant.resumeStatus", {
    status: ready ? micLabel : status,
  });
  const discovering = trigger && connect.status === "loading";
  const talkLabel =
    connect.status === "error" ||
    (connect.status === "ready" && !connect.hasProviders)
      ? t("common:actions.retry")
      : connect.status === "ready" && !connect.canConnect
        ? t("common:actions.openSettings")
        : t("settings:liveAssistant.talk");
  const Preview =
    state.camera && active
      ? (
          require("../components/MobileCameraPreview") as typeof import("../components/MobileCameraPreview")
        ).MobileCameraPreview
      : null;
  const previewWidth = Math.min(116, width * 0.29, height * 0.24);

  const dock = (
    <KeyboardAvoidingView
      pointerEvents="box-none"
      enabled={active || minimized}
      behavior="padding"
      style={StyleSheet.absoluteFill}
    >
      <View
        pointerEvents="box-none"
        style={[
          layout.dock,
          (!active || (inReader && top)) && layout.edge,
          top && layout.top,
          getSafeSidePadding({
            left: insets.left + sideGap,
            right: folded ? pose.marginRight : insets.right + sideGap,
          }),
          {
            paddingTop: insets.top + (top ? 64 : 12),
            paddingBottom: top && !playerVisible ? insets.bottom : bottom,
          },
        ]}
      >
        {active && ready && messages && (
          <View
            style={[styles.messages, keyboardVisible && layout.editing]}
            testID="live-assistant-chat"
            onAccessibilityEscape={() => setMessages(false)}
          >
            {/* Only the history and its header scroll. Keep the composer above the controls. */}
            <ScrollView
              ref={scroll}
              style={layout.history}
              contentContainerStyle={layout.historyContent}
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={() =>
                scroll.current?.scrollToEnd({ animated: false })
              }
            >
              {textChat && (
                <Text accessibilityRole="header" style={styles.title}>
                  {status}
                </Text>
              )}
              {report && (
                <View className="rounded-lg bg-surface-canvas p-2">
                  <Text className="text-text-primary">
                    {formatter.formatDuration(report.seconds)} ·{" "}
                    {report.target.start_date} – {report.target.end_date}
                  </Text>
                  <Link
                    href="/performance"
                    className="text-text-primary underline"
                    onPress={minimize}
                  >
                    {t("learning:performance.title")}
                  </Link>
                </View>
              )}
              {textChat &&
                state.timeline.map((entry) =>
                  entry.kind === "message" ? (
                    <View key={entry.id}>
                      <Text className="text-sm font-semibold text-text-secondary">
                        {t(
                          entry.role === "assistant"
                            ? "voice:conversation.roles.assistant"
                            : "voice:conversation.roles.user",
                        )}
                      </Text>
                      <Text selectable className="text-text-primary">
                        {entry.text}
                      </Text>
                    </View>
                  ) : entry.kind === "tool" ? (
                    <AssistantToolRow
                      key={entry.id}
                      tool={entry}
                      onInspect={() => {}}
                    />
                  ) : null,
                )}
            </ScrollView>
            {textChat ? (
              <AssistantMessageInput
                controller={controller}
                {...labCallControls(state, true, t).input}
                label={t("settings:liveAssistant.message")}
              />
            ) : (
              <SettingsActionButton
                label={t("common:actions.close")}
                onPress={() => setMessages(false)}
              />
            )}
          </View>
        )}
        <View
          pointerEvents="box-none"
          style={[
            layout.action,
            active ? layout.call : layout.edge,
            active && top && layout.top,
          ]}
          onLayout={measureAction}
        >
          {active && ready && !messages && !keyboardVisible && (
            <AssistantCallCaption key={pathname} controller={controller} />
          )}
          {active ? (
            <AssistantCallControls
              state={state}
              status={status}
              motion={motion}
              speaker={speaker}
              messages={messages}
              onSpeaker={toggleSpeaker}
              onMic={toggleMic}
              onCamera={toggleCamera}
              onMessages={
                textChat
                  ? () => {
                      if (!messages) controller.cameraOff();
                      setMessages(!messages);
                    }
                  : undefined
              }
              onMinimize={minimize}
              onEnd={end}
            />
          ) : (
            <>
              {trigger && textChat && (discovering || connect.canConnect) && (
                <SettingsActionButton
                  busy={discovering}
                  label={t("settings:liveAssistant.connectWithoutMic")}
                  onPress={() => start(false)}
                />
              )}
              <AssistantFloatingAction
                key={surface}
                mode={minimized ? "resume" : trigger ? "trigger" : "shortcut"}
                label={
                  minimized
                    ? resumeLabel
                    : trigger
                      ? talkLabel
                      : t("settings:liveAssistant.open")
                }
                atEdge={pose.atScreenEdge}
                motion={motion}
                loading={minimized ? !ready : discovering}
                micOn={minimized && state.mic}
                onPress={() => {
                  if (minimized) setSurface("call");
                  else if (trigger) start(true);
                  else setSurface("trigger");
                }}
                minimizeLabel={t("settings:liveAssistant.minimize")}
                onDismiss={end}
                onFold={() => setSurface("docked")}
              />
            </>
          )}
        </View>
      </View>
    </KeyboardAvoidingView>
  );

  return (
    <View
      pointerEvents="box-none"
      style={layout.overlay}
      testID="live-assistant-overlay"
    >
      {(active || minimized) && (
        <CallLighting
          audio={audio}
          state={state}
          minimized={minimized}
          motion={motion}
        />
      )}
      {Preview && state.camera && (
        <View
          pointerEvents="none"
          style={[
            styles.preview,
            {
              top: insets.top + 64 + (top ? topActionHeight + 8 : 0),
              end: (I18nManager.isRTL ? insets.left : insets.right) + 12,
              width: previewWidth,
              height: (previewWidth * 4) / 3,
            },
          ]}
        >
          {!state.cameraSharing && (
            <View style={layout.previewLoading}>
              <ActivityIndicator color={colors.text.secondary} />
            </View>
          )}
          <Preview
            capture={state.camera}
            liveFrames={state.provider === "gemini"}
            label={t("settings:liveAssistant.cameraPreview")}
          />
        </View>
      )}
      {PlayerDockViewport ? (
        <PlayerDockViewport
          pointerEvents="box-none"
          style={StyleSheet.absoluteFill}
          measuredWidth={width}
          tabBottom={top || keyboardVisible ? null : (tabBottom ?? null)}
        >
          {dock}
        </PlayerDockViewport>
      ) : (
        dock
      )}
    </View>
  );
}
