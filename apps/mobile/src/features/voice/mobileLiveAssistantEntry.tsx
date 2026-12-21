import {
  createContext,
  memo,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useSegments } from "expo-router";
import { useMMKVBoolean } from "react-native-mmkv";
import { useAuthStore, useSettingsStore } from "@lumoralingo/store";
import {
  useClientCapabilities,
  useContinuingClientOffer,
} from "@lumoralingo/shared/client-policy";
import { mobileMMKV } from "../../lib/mmkvStorage";
import { getApiBaseUrl } from "../../lib/platform-init";
import { isTabNavigatorPath } from "../../navigation/routes";
import { useIsHomeSetupVisible } from "../nav/useHomeSetup";

export type MobileAssistantSurface =
  "closed" | "docked" | "trigger" | "call" | "minimized";

// Focused screens keep their own controls. Only deliberate actions follow them.
const focusRoute =
  /^\/(?:reading|review|study|sentence-study|player|podcast\/player|audiobook\/listen|comic|pdf(?:-visual|-webview)?)(?:\/|$)/;
const exclusiveRoute =
  /^\/(?:auth|login|welcome|voice|voice-lab|assistant-lab|debug)(?:\/|$)/;

const SettingsDockClearance = createContext(0);
const AssistantActive = createContext(false);
const ReportAssistantActive = createContext<(active: boolean) => void>(
  () => {},
);

export function useMobileAssistantActive() {
  return useContext(AssistantActive);
}

export const ReportAssistantSettingsDock = createContext<
  (clearance: number) => void
>(() => {});

// Both opt-ins are off until explicitly enabled for this account on this device.
export function useMobileAssistantEnabled(scope: string | null) {
  return useMMKVBoolean(`live-assistant-enabled:v1:${scope}`, mobileMMKV);
}

export function useMobileAssistantTextChat(scope: string) {
  return useMMKVBoolean(`live-assistant-text-chat:v1:${scope}`, mobileMMKV);
}

export function useAssistantSettingsDockClearance() {
  return useContext(SettingsDockClearance);
}

export function MobileLiveAssistantEntry({
  children,
  enabled,
}: {
  children: ReactNode;
  enabled: boolean;
}) {
  const [clearance, setClearance] = useState(0);
  const [active, setActive] = useState(false);
  return (
    <SettingsDockClearance.Provider value={clearance}>
      <AssistantActive.Provider value={active}>
        {children}
      </AssistantActive.Provider>
      <ReportAssistantSettingsDock.Provider value={setClearance}>
        <ReportAssistantActive.Provider value={setActive}>
          {enabled && <AssistantSlot />}
        </ReportAssistantActive.Provider>
      </ReportAssistantSettingsDock.Provider>
    </SettingsDockClearance.Provider>
  );
}

const AssistantSlot = memo(function AssistantSlot() {
  const scope = useAuthStore((s) => s.user && s.sessionScope);
  const pathname = usePathname();
  const segments = useSegments();
  const setupVisible = useIsHomeSetupVisible();
  const caps = useClientCapabilities();
  const [enabled] = useMobileAssistantEnabled(scope);
  const showShortcut = useSettingsStore((s) => s.showLiveAssistantShortcut);
  const origin = getApiBaseUrl();
  const eligible =
    !!scope &&
    enabled &&
    showShortcut &&
    !setupVisible &&
    !exclusiveRoute.test(pathname);
  const offered =
    eligible &&
    caps?.features?.beta_opt_in?.state === "available" &&
    (
      require("@lumoralingo/shared/assistant") as typeof import("@lumoralingo/shared/assistant")
    ).canUseLiveAssistant(caps, origin);
  const key = JSON.stringify([scope, origin]);
  const keepHost = useContinuingClientOffer(!!offered, eligible ? key : null);
  if (!eligible || !scope || !keepHost) return null;

  return (
    <ScopedAssistantSlot
      key={key}
      offered={!!offered}
      origin={origin}
      scope={scope}
      pathname={pathname}
      route={`/${segments.join("/")}`}
      isTabScreen={isTabNavigatorPath(pathname, segments)}
    />
  );
});

function ScopedAssistantSlot({
  offered,
  origin,
  scope,
  pathname,
  route,
  isTabScreen,
}: {
  offered: boolean;
  origin: string;
  scope: string;
  pathname: string;
  route: string;
  isTabScreen: boolean;
}) {
  const onBetaScreen = pathname === "/settings/beta";
  // Switching on here reveals Talk once. Revisiting the screen respects a folded mic.
  const [surface, setSurface] = useState<MobileAssistantSurface>(
    onBetaScreen ? "trigger" : "closed",
  );

  // The microphone can remain open on Home or Settings while a call is minimized.
  const reportActive = useContext(ReportAssistantActive);
  const active = surface === "call" || surface === "minimized";
  useLayoutEffect(() => {
    if (!active) return;
    reportActive(true);
    return () => reportActive(false);
  }, [active, reportActive]);

  const focus = focusRoute.test(pathname);
  const browse = isTabScreen && !focus && !/^\/settings(?:\/|$)/.test(pathname);
  // Limit only the passive shortcut. A deliberate reveal or minimized call
  // stays available when navigating into ordinary detail and study screens.
  if (surface === "closed" && !browse && !onBetaScreen) return null;
  const { MobileLiveAssistantHost } =
    require("./screens/MobileLiveAssistantHost") as typeof import("./screens/MobileLiveAssistantHost");
  return (
    <MobileLiveAssistantHost
      offered={offered}
      origin={origin}
      scope={scope}
      pathname={pathname}
      route={route}
      isTabScreen={isTabScreen}
      focusLayout={focus}
      surface={surface}
      setSurface={setSurface}
    />
  );
}
