import { Tabs } from "expo-router";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Home,
  ListChecks,
  BarChart2,
  Radio,
  Settings,
} from "lucide-react-native";
import {
  FLOATING_TAB_ICON_SIZE,
  createFloatingTabBarOptions,
} from "../../src/navigation/tabBarStyle";

import { useMobileTheme } from "../../src/theme/mobileThemeContext";
import { MobileTabBarButton } from "../../src/navigation/MobileTabBarButton";
import {
  MobileLibraryUploadTabButton,
  MobileLibraryUploadTabIcon,
} from "../../src/features/content-upload/MobileLibraryUploadTabIcon";

export default function TabsLayout() {
  const { t } = useI18n();
  const { colors, surfaces } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const tabBarOptions = createFloatingTabBarOptions(insets.bottom, colors);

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
        name="library"
        options={{
          title: t("navigation:tabs.library"),
          tabBarButton: (props) => <MobileLibraryUploadTabButton {...props} />,
          tabBarButtonTestID: "mobile-tab-library",
          tabBarIcon: ({ color }) => (
            <MobileLibraryUploadTabIcon
              size={FLOATING_TAB_ICON_SIZE}
              color={color}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="podcast"
        options={{
          title: t("navigation:tabs.podcast"),
          tabBarButtonTestID: "mobile-tab-podcast",
          tabBarIcon: ({ color }) => (
            <Radio size={FLOATING_TAB_ICON_SIZE} color={color} />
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
    </Tabs>
  );
}
