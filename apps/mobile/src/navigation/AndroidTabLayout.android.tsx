import { useI18n } from "@lumoralingo/i18n/react";
import { Tabs } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  BookOpen,
  ChartNoAxesCombined,
  Headphones,
  House,
  Layers,
} from "lucide-react-native";

import { useMobileContentUploadSnapshot } from "../features/content-upload/MobileContentUploadProvider";
import { useMobileTheme } from "../theme/mobileThemeContext";
import AndroidGlassTabBar from "./AndroidGlassTabBar.android";
import CallstackAndroidTabLayout from "./CallstackAndroidTabLayout.android";
import {
  USE_ANDROID_GLASS_TABS,
  USE_OWNED_ANDROID_TABS,
} from "./androidTabTrial";
import { getFloatingTabBarInset } from "./tabBarStyle";

function AndroidGlassTabs() {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const uploads = useMobileContentUploadSnapshot();
  const libraryLabel = uploads.isActive
    ? t("sources:uploads.mobile.tabUploading")
    : uploads.failedCount > 0
      ? t("sources:uploads.mobile.tabAttention")
      : t("navigation:tabs.library");

  return (
    <Tabs
      backBehavior="history"
      tabBar={(props) => <AndroidGlassTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        lazy: true,
        // Keep React trees available for rapid native tab selection;
        // the native screen container still detaches inactive views.
        freezeOnBlur: false,
        animation: "none",
        sceneStyle: { backgroundColor: colors.surface.canvas },
        // Metadata for JS Tabs' bar-height context, not padding on every scene.
        // Screens retain their existing scroll-tail clearance; do not add it twice.
        tabBarStyle: {
          position: "absolute",
          height: getFloatingTabBarInset(insets.bottom),
        },
      }}
    >
      <Tabs.Screen
        name="nav"
        options={{
          title: t("navigation:tabs.home"),
          tabBarButtonTestID: "mobile-tab-home",
          tabBarIcon: ({ color, size }) => <House color={color} size={size} />,
        }}
      />
      <Tabs.Screen
        name="library"
        options={{
          title: t("navigation:tabs.library"),
          tabBarLabel: libraryLabel,
          tabBarAccessibilityLabel: libraryLabel,
          tabBarBadge: uploads.failedCount > 0 ? "!" : undefined,
          tabBarButtonTestID: "mobile-tab-library",
          tabBarIcon: ({ color, size }) => (
            <BookOpen color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="podcast"
        options={{
          title: t("navigation:tabs.podcast"),
          tabBarButtonTestID: "mobile-tab-podcast",
          tabBarIcon: ({ color, size }) => (
            <Headphones color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="index"
        options={{
          title: t("navigation:tabs.review"),
          tabBarButtonTestID: "mobile-tab-review",
          tabBarIcon: ({ color, size }) => <Layers color={color} size={size} />,
        }}
      />
      <Tabs.Screen
        name="stats"
        options={{
          title: t("navigation:tabs.stats"),
          tabBarButtonTestID: "mobile-tab-stats",
          tabBarIcon: ({ color, size }) => (
            <ChartNoAxesCombined color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen name="settings" options={{ href: null }} />
    </Tabs>
  );
}

export default function AndroidTabLayout() {
  if (USE_OWNED_ANDROID_TABS) {
    // Do not evaluate requireNativeView on older APKs while the trial is disabled.
    const OwnedLayout = require("./owned-android-tab-layout.android").default;
    return <OwnedLayout />;
  }
  return USE_ANDROID_GLASS_TABS ? (
    <AndroidGlassTabs />
  ) : (
    <CallstackAndroidTabLayout />
  );
}
