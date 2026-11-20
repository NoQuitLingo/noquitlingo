import {
  createNativeBottomTabNavigator,
  type NativeBottomTabNavigationEventMap,
  type NativeBottomTabNavigationOptions,
} from "@bottom-tabs/react-navigation";
import { useI18n } from "@lumoralingo/i18n/react";
import { withLayoutContext } from "expo-router";
import type {
  ParamListBase,
  TabNavigationState,
} from "expo-router/react-navigation";

import { useMobileContentUploadSnapshot } from "../features/content-upload/MobileContentUploadProvider";
import { useIsHomeSetupVisible } from "../features/nav/useHomeSetup";
import { rgbaToken } from "../styles/tokens";
import { useMobileTheme } from "../theme/mobileThemeContext";
import ExpoAndroidNativeTabLayout from "./AndroidNativeTabLayout";

// Keep the prior Android implementation available for a one-line rollback.
// iOS never imports this platform-specific module or the Callstack navigator.
const USE_CALLSTACK_NATIVE_TABS = true;

const Navigator = createNativeBottomTabNavigator().Navigator;
const CallstackTabs = withLayoutContext<
  NativeBottomTabNavigationOptions,
  typeof Navigator,
  TabNavigationState<ParamListBase>,
  NativeBottomTabNavigationEventMap
>(Navigator);

const icons = {
  home: require("../../assets/navigation/android/home.svg"),
  library: require("../../assets/navigation/android/library.svg"),
  podcast: require("../../assets/navigation/android/podcast.svg"),
  review: require("../../assets/navigation/android/review.svg"),
  stats: require("../../assets/navigation/android/stats.svg"),
};

function AndroidCallstackTabs() {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const uploads = useMobileContentUploadSnapshot();
  const setupVisible = useIsHomeSetupVisible();
  // Callstack uses the tab title for native accessibility as well as display.
  const libraryLabel = uploads.isActive
    ? t("sources:uploads.mobile.tabUploading")
    : uploads.failedCount > 0
      ? t("sources:uploads.mobile.tabAttention")
      : t("navigation:tabs.library");

  return (
    <CallstackTabs
      id={undefined}
      backBehavior="history"
      labeled
      tabBarHidden={setupVisible}
      tabBarStyle={{ backgroundColor: colors.surface.canvas }}
      tabBarActiveTintColor={colors.action.primaryBg}
      tabBarInactiveTintColor={colors.text.secondary}
      activeIndicatorColor={rgbaToken(colors.action.primaryBgRgb, 0.12)}
      rippleColor={rgbaToken(colors.action.primaryBgRgb, 0.06)}
      tabLabelStyle={{ fontFamily: "Inter", fontSize: 12, fontWeight: "500" }}
      screenOptions={{
        lazy: true,
        freezeOnBlur: true,
        sceneStyle: { backgroundColor: colors.surface.canvas },
      }}
    >
      <CallstackTabs.Screen
        name="nav"
        options={{
          title: t("navigation:tabs.home"),
          tabBarButtonTestID: "mobile-tab-home",
          tabBarIcon: () => icons.home,
        }}
      />
      <CallstackTabs.Screen
        name="library"
        options={{
          title: t("navigation:tabs.library"),
          tabBarLabel: libraryLabel,
          tabBarBadge: uploads.failedCount > 0 ? "!" : undefined,
          tabBarButtonTestID: "mobile-tab-library",
          tabBarIcon: () => icons.library,
        }}
      />
      <CallstackTabs.Screen
        name="podcast"
        options={{
          title: t("navigation:tabs.podcast"),
          tabBarButtonTestID: "mobile-tab-podcast",
          tabBarIcon: () => icons.podcast,
        }}
      />
      <CallstackTabs.Screen
        name="index"
        options={{
          title: t("navigation:tabs.review"),
          tabBarButtonTestID: "mobile-tab-review",
          tabBarIcon: () => icons.review,
        }}
      />
      <CallstackTabs.Screen
        name="stats"
        options={{
          title: t("navigation:tabs.stats"),
          tabBarButtonTestID: "mobile-tab-stats",
          tabBarIcon: () => icons.stats,
        }}
      />
      <CallstackTabs.Screen
        name="settings"
        options={{ tabBarItemHidden: true }}
      />
    </CallstackTabs>
  );
}

export default function AndroidTabLayout() {
  return USE_CALLSTACK_NATIVE_TABS ? (
    <AndroidCallstackTabs />
  ) : (
    <ExpoAndroidNativeTabLayout />
  );
}
