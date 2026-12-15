import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  AppState,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Link, usePathname, useRouter, useSegments } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { authService } from "@lumoralingo/api";
import { useAuthStore, useSettingsStore } from "@lumoralingo/store";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  ActivityAssistant,
  createAssistantLab,
  isLocalAssistantOrigin,
  labCallControls,
  useAssistantConnect,
  messageLabel,
  type Target,
} from "@lumoralingo/shared/assistant";
import { subscribeCurrentActivity } from "@lumoralingo/shared/current-activity";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { getApiBaseUrl } from "../../../lib/platform-init";
import { SettingsActionButton } from "../../settings/ExpoSettingsControls";
import {
  AssistantMessageInput,
  AssistantToolRow,
} from "../components/AssistantLabControls";
import { LabToolPicker } from "../components/LabToolPicker";
import { useMobileTheme } from "../../../theme/mobileThemeContext";
import { MobileLabAudio } from "../components/MobileLabAudio";

const overlay = StyleSheet.create({
  host: {
    position: "absolute",
    bottom: 0,
    left: 12,
    zIndex: 70,
    alignItems: "flex-end",
  },
}).host;

export function MobileLiveAssistantHost() {
  const scope = useAuthStore((s) => s.user && s.sessionScope);
  const showShortcut = useSettingsStore((s) => s.showLiveAssistantShortcut);
  const pathname = usePathname();
  const segments = useSegments();
  const origin = getApiBaseUrl();
  if (
    !showShortcut ||
    !scope ||
    !isLocalAssistantOrigin(origin) ||
    /^\/(?:auth(?:\/|$)|login|welcome|assistant-lab)/.test(pathname)
  )
    return null;
  return (
    <AssistantPanel
      key={`${scope}:${origin}`}
      route={`/${segments.join("/")}`}
      origin={origin}
    />
  );
}

function AssistantPanel({ route, origin }: { route: string; origin: string }) {
  const { locale } = useI18n();
  const router = useRouter();
  const input = useRef({ locale, route, router });
  input.current = { locale, route, router };
  const [expanded, setExpanded] = useState(false);
  const [report, setReport] = useState<{
    target: Extract<Target, { kind: "statistics" }>;
    seconds: number;
  } | null>(null);
  const [controller] = useState(() =>
    createAssistantLab({
      platform: "mobile",
      origin,
      currentOrigin: getApiBaseUrl,
      getToken: () => authService.getAccessToken(),
      cameraAvailable: false,
      liveAudio: new MobileLabAudio(() => {}),
      followNavigation: true,
      notice: (message) =>
        showNativeNotice({
          message,
          tone: "warning",
          dedupeKey: "live-assistant",
        }),
      lesson: new ActivityAssistant(
        Platform.OS === "ios" ? "ios" : "android",
        () => input.current.locale,
        () => input.current.route,
        (target, seconds) => {
          if (target.kind === "passage") {
            input.current.router.push({
              pathname: "/reading/[id]",
              params: {
                id: target.source_id,
                assistant_sentence: String(target.sentence_index),
                assistant_revision: target.revision,
              },
            });
            setExpanded(false);
          } else if (seconds !== undefined) {
            setReport({ target, seconds });
            setExpanded(true);
          }
        },
      ),
    }),
  );
  const state = useSyncExternalStore(controller.subscribe, controller.get);
  const ready = state.state === "ready";
  const savedProvider = useSettingsStore((s) => s.liveAssistantProvider);
  const connect = useAssistantConnect(
    controller,
    {
      cache: getMobileClientCache(),
      savedProvider,
      enabled: expanded && state.state === "idle",
    },
    () => {
      setExpanded(false);
      router.push("/settings/preferences");
    },
  );
  const insets = useSafeAreaInsets();
  const { nativeWindFallbacks } = useMobileTheme();
  const scroll = useRef<ScrollView>(null);
  useEffect(() => {
    const stop = () => {
      controller.stop();
      setReport(null);
    };
    const unsubscribe = subscribeCurrentActivity(controller.refreshScene);
    const retire = authService.subscribeRuntimeRetirement(stop);
    const appState = AppState.addEventListener("change", (activity) => {
      if (
        activity === "active" ||
        (activity === "inactive" && controller.get().micStarting)
      )
        return;
      stop();
    });
    return () => {
      appState.remove();
      unsubscribe();
      retire();
      controller.stop();
    };
  }, [controller]);
  useEffect(controller.refreshScene, [controller, route]);
  const call = labCallControls(state);
  return (
    <View
      pointerEvents="box-none"
      style={[
        overlay,
        { top: insets.top + 60, right: Math.max(insets.right, 12) },
      ]}
    >
      <View
        style={nativeWindFallbacks.borderDefault}
        className="rounded-xl border border-border-default bg-surface-card"
      >
        <SettingsActionButton
          size="sm"
          label={
            expanded
              ? "Collapse assistant"
              : state.state === "idle"
                ? "Live Assistant"
                : "Open Live Assistant"
          }
          onPress={() => setExpanded(!expanded)}
        />
      </View>
      {expanded && (
        <View
          accessibilityLabel="Assistant conversation"
          className="mt-2 w-96 max-w-full gap-2 rounded-xl border border-border-default bg-surface-card p-3"
          style={[nativeWindFallbacks.borderDefault, { maxHeight: "70%" }]}
        >
          <ScrollView
            ref={scroll}
            className="min-h-0"
            keyboardShouldPersistTaps="handled"
            style={{ flexGrow: 0, flexShrink: 1 }}
            onContentSizeChange={() => {
              if (state.state !== "idle")
                scroll.current?.scrollToEnd({ animated: false });
            }}
          >
            <LabToolPicker {...state} controller={controller} />
            {report && (
              <View className="mt-2 rounded-lg bg-surface-canvas p-2">
                <Text className="text-text-primary">
                  {report.seconds.toLocaleString(locale)} seconds ·{" "}
                  {report.target.start_date} – {report.target.end_date}
                </Text>
                <Link
                  href="/performance"
                  className="text-text-primary underline"
                >
                  Open performance report
                </Link>
              </View>
            )}
            {state.timeline.map((entry) =>
              entry.kind === "message" ? (
                <View key={entry.id} className="mt-2">
                  <Text className="text-sm font-semibold text-text-secondary">
                    {messageLabel(entry)}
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
          {ready && (
            <AssistantMessageInput controller={controller} {...call.input} />
          )}
          <View className="flex-row flex-wrap items-center gap-2">
            {state.state === "idle" ? (
              <SettingsActionButton
                size="sm"
                label={connect.label}
                disabled={connect.disabled}
                onPress={() => {
                  setReport(null);
                  connect.start();
                }}
              />
            ) : (
              <>
                <Text
                  accessibilityLiveRegion="polite"
                  className="text-sm text-text-primary"
                >
                  {call.status}
                </Text>
                {ready && (
                  <SettingsActionButton
                    size="sm"
                    label={call.mic.label}
                    disabled={call.mic.disabled}
                    onPress={() => {
                      if (state.mic || state.micStarting) controller.micOff();
                      else void controller.micOn();
                    }}
                  />
                )}
                <SettingsActionButton
                  size="sm"
                  label={call.hangUpLabel}
                  onPress={() => {
                    controller.stop();
                    setReport(null);
                  }}
                />
              </>
            )}
          </View>
        </View>
      )}
    </View>
  );
}
