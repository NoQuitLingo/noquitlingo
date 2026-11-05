import { Tabs } from "expo-router";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileNavigationIcon } from "../../src/navigation/MobileNavigationIcon";
import { useTabIconMotion } from "../../src/navigation/useTabIconMotion";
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
  const { onTabFocus, animationKey } = useTabIconMotion();
  const tabBarOptions = createFloatingTabBarOptions(insets.bottom, colors);

  return (
    <Tabs
      screenListeners={({ route }) => ({
        focus: () => onTabFocus(route.name),
      })}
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
          tabBarIcon: ({ color, focused }) => (
            <MobileNavigationIcon
              icon="home"
              size={FLOATING_TAB_ICON_SIZE}
              color={color}
              active={focused}
              animationKey={animationKey("home")}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="library"
        options={{
          title: t("navigation:tabs.library"),
          tabBarButton: (props) => <MobileLibraryUploadTabButton {...props} />,
          tabBarButtonTestID: "mobile-tab-library",
          tabBarIcon: ({ color, focused }) => (
            <MobileLibraryUploadTabIcon
              size={FLOATING_TAB_ICON_SIZE}
              color={color}
              active={focused}
              animationKey={animationKey("library")}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="podcast"
        options={{
          title: t("navigation:tabs.podcast"),
          tabBarButtonTestID: "mobile-tab-podcast",
          tabBarIcon: ({ color, focused }) => (
            <MobileNavigationIcon
              icon="podcast"
              size={FLOATING_TAB_ICON_SIZE}
              color={color}
              active={focused}
              animationKey={animationKey("podcast")}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="index"
        options={{
          title: t("navigation:tabs.review"),
          tabBarButtonTestID: "mobile-tab-review",
          tabBarIcon: ({ color, focused }) => (
            <MobileNavigationIcon
              icon="review"
              size={FLOATING_TAB_ICON_SIZE}
              color={color}
              active={focused}
              animationKey={animationKey("review")}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="stats"
        options={{
          title: t("navigation:tabs.stats"),
          tabBarButtonTestID: "mobile-tab-stats",
          tabBarIcon: ({ color, focused }) => (
            <MobileNavigationIcon
              icon="stats"
              size={FLOATING_TAB_ICON_SIZE}
              color={color}
              active={focused}
              animationKey={animationKey("stats")}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: t("navigation:tabs.settings"),
          tabBarButtonTestID: "mobile-tab-settings",
          tabBarIcon: ({ color, focused }) => (
            <MobileNavigationIcon
              icon="settings"
              size={FLOATING_TAB_ICON_SIZE}
              color={color}
              active={focused}
              animationKey={animationKey("settings")}
            />
          ),
        }}
      />

      <Tabs.Screen name="dictionary" options={{ href: null }} />
    </Tabs>
  );
}
