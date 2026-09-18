import { Tabs } from "expo-router";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Home, ListChecks, BarChart2, Settings } from "lucide-react-native";
import {
  FLOATING_TAB_ICON_SIZE,
  createFloatingTabBarOptions,
} from "../../src/navigation/tabBarStyle";

import { useMobileTheme } from "../../src/theme/mobileThemeContext";
import { MobileTabBarButton } from "../../src/navigation/MobileTabBarButton";
import { MobileSourcesUploadTabIcon } from "../../src/features/content-upload/MobileSourcesUploadTabIcon";
import { useMobileContentUploads } from "../../src/features/content-upload/MobileContentUploadProvider";

export default function TabsLayout() {
  const { t } = useI18n();
  const { colors, surfaces } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const tabBarOptions = createFloatingTabBarOptions(insets.bottom, colors);
  const { snapshot: uploadSnapshot } = useMobileContentUploads();
  const sourcesAccessibilityLabel = uploadSnapshot.isActive
    ? t("sources:uploads.mobile.tabUploading")
    : uploadSnapshot.failedCount > 0
      ? t("sources:uploads.mobile.tabAttention")
      : t("navigation:tabs.sources");

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        sceneStyle: surfaces.page,
        ...tabBarOptions,
        tabBarHideOnKeyboard: true,
        tabBarButton: (props) => <MobileTabBarButton {...props} />,
      }}
    >
      <Tabs.Screen
        name="nav"
        options={{
          title: t("navigation:tabs.home"),
          tabBarButtonTestID: "mobile-tab-home",
          tabBarIcon: ({ color }) => (
            <Home size={FLOATING_TAB_ICON_SIZE} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="sources"
        options={{
          title: t("navigation:tabs.sources"),
          tabBarAccessibilityLabel: sourcesAccessibilityLabel,
          tabBarButtonTestID: "mobile-tab-sources",
          tabBarIcon: ({ color }) => (
            <MobileSourcesUploadTabIcon
              size={FLOATING_TAB_ICON_SIZE}
              color={color}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="index"
        options={{
          title: t("navigation:tabs.review"),
          tabBarButtonTestID: "mobile-tab-review",
          tabBarIcon: ({ color }) => (
            <ListChecks size={FLOATING_TAB_ICON_SIZE} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="stats"
        options={{
          title: t("navigation:tabs.stats"),
          tabBarButtonTestID: "mobile-tab-stats",
          tabBarIcon: ({ color }) => (
            <BarChart2 size={FLOATING_TAB_ICON_SIZE} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: t("navigation:tabs.settings"),
          tabBarButtonTestID: "mobile-tab-settings",
          tabBarIcon: ({ color }) => (
            <Settings size={FLOATING_TAB_ICON_SIZE} color={color} />
          ),
        }}
      />

      <Tabs.Screen name="dictionary" options={{ href: null }} />
      <Tabs.Screen name="podcast" options={{ href: null }} />
      <Tabs.Screen name="audiobook" options={{ href: null }} />
    </Tabs>
  );
}
