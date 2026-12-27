import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import { Redirect, useIsFocused, useRouter } from "expo-router";
import { authService } from "@noquitlingo/api";
import { useAuthStore } from "@noquitlingo/store";
import {
  useClientCapabilities,
  useContinuingClientOffer,
} from "@noquitlingo/shared/client-policy";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  AssistantLesson,
  type AssistantController,
  type View as AssistantView,
  createAssistantSession,
  isLocalAssistantOrigin,
  liveAssistantFeature,
} from "@noquitlingo/shared/assistant";
import { getApiBaseUrl } from "../../../lib/platform-init";
import { tabNavigatorRoutes } from "../../../navigation/routes";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { AssistantLabControls } from "../components/AssistantLabControls";
import {
  MobileLabAudio,
  usesLabSpeakerphone,
} from "../components/MobileLabAudio";

export function AssistantLabScreen() {
  const focused = useIsFocused();
  const scope = useAuthStore((s) => s.user && s.sessionScope);
  const origin = getApiBaseUrl();
  const caps = useClientCapabilities();
  const admitted = useContinuingClientOffer(
    !!liveAssistantFeature(caps),
    focused && scope ? scope : null,
  );
  if (caps === undefined) return null;
  if (
    !__DEV__ ||
    !scope ||
    !isLocalAssistantOrigin(origin) ||
    (focused && !admitted)
  )
    return <Redirect href="/" />;
  return focused ? (
    <Session key={`${scope}:${origin}`} origin={origin} />
  ) : null;
}

function Session({ origin }: { origin: string }) {
  const [speakerActive, setSpeakerActive] = useState<boolean | null>(null);
  const { locale } = useI18n();
  const lang = useRef(locale);
  lang.current = locale;
  const [lesson] = useState(
    () =>
      new AssistantLesson(
        Platform.OS === "ios" ? "ios" : "android",
        () => lang.current,
      ),
  );
  const [audio] = useState(() => new MobileLabAudio(setSpeakerActive));
  const [controller] = useState(() =>
    createAssistantSession({
      mode: "lab",
      platform: "mobile",
      lesson,
      origin,
      currentOrigin: getApiBaseUrl,
      getToken: () => authService.getAccessToken(),
      cameraAvailable: !!requireOptionalNativeModule("ExpoCamera"),
      liveAudio: audio,
      notice: (message) =>
        showNativeNotice({
          message,
          tone: "warning",
          dedupeKey: "assistant-lab",
        }),
    }),
  );
  const { timeline: _, ...session } = useSyncExternalStore(
    controller.subscribe,
    controller.get,
  );
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") return;
      const v = controller.get();
      // Keep the conversation through an iOS permission sheet. Both inputs suppress
      // frames while inactive; a real move to the background always retires the session.
      if (s === "inactive" && (v.micStarting || (v.camera && !v.cameraSharing)))
        return;
      // Android's pre-connect permission Activity can pause the host. No socket or capture exists yet.
      if (
        Platform.OS === "android" &&
        v.state === "connecting" &&
        v.micStarting
      )
        return;
      controller.stop();
      lesson.close();
    });
    return () => {
      sub.remove();
      controller.stop();
      lesson.close();
    };
  }, [controller, lesson]);
  return (
    <LabSession
      {...session}
      controller={controller}
      lesson={lesson}
      audio={audio}
      speakerActive={speakerActive}
    />
  );
}

// Pass session fields separately so streaming captions redraw only HistoryPane.
const LabSession = memo(function LabSession({
  controller,
  lesson,
  audio,
  speakerActive,
  ...state
}: Omit<AssistantView, "timeline"> & {
  controller: AssistantController;
  lesson: AssistantLesson;
  audio: MobileLabAudio;
  speakerActive: boolean | null;
}) {
  const router = useRouter();
  const { t } = useI18n();
  const Preview = state.camera
    ? (
        require("../components/MobileCameraPreview") as typeof import("../components/MobileCameraPreview")
      ).MobileCameraPreview
    : null;
  const route = Platform.OS === "ios" || state.mic ? speakerActive : null;
  return (
    <AssistantLabControls
      controller={controller}
      lesson={lesson}
      state={state}
      speakerActive={route}
      onToggleSpeaker={
        usesLabSpeakerphone
          ? () => {
              if (route === null || controller.get().state !== "ready") return;
              try {
                audio.setSpeakerEnabled(!route);
              } catch {
                showNativeNotice({
                  message: t("settings:liveAssistant.lab.speakerRetry"),
                  tone: "warning",
                  dedupeKey: "assistant-lab-speaker",
                });
              }
            }
          : undefined
      }
      onBack={() =>
        router.canGoBack()
          ? router.back()
          : router.replace(tabNavigatorRoutes.stats)
      }
    >
      {Preview && state.camera && (
        <Preview
          capture={state.camera}
          liveFrameMode={
            state.profile?.camera_mode === "continuous"
              ? "continuous"
              : undefined
          }
        />
      )}
    </AssistantLabControls>
  );
});
