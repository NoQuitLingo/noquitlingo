import { Tabs } from "expo-router";
import { Platform, Text } from "react-native";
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
import { FloatingTabBarBackground } from "../../src/navigation/FloatingTabBarBackground";
import { FloatingTabSelectionProvider } from "../../src/navigation/FloatingTabSelection";
import { markTabNavigationFocus } from "../../src/navigation/tabNavigationTrace";
import {
  MobileLibraryUploadTabButton,
  MobileLibraryUploadTabIcon,
} from "../../src/features/content-upload/MobileLibraryUploadTabIcon";

import AndroidNativeTabLayout from "../../src/navigation/AndroidTabLayout";
import IosNativeTabLayout from "../../src/navigation/IosNativeTabLayout";
import { MobileTabTopInsetProvider } from "../../src/navigation/MobileTabScreen";
import { useIsHomeSetupVisible } from "../../src/features/nav/useHomeSetup";

export default function TabsLayout() {
  if (Platform.OS === "android") return <AndroidNativeTabLayout />;
  if (Platform.OS === "ios") {
    return (
      <MobileTabTopInsetProvider>
        <IosNativeTabLayout />
      </MobileTabTopInsetProvider>
    );
  }
  return <LegacyTabsLayout />;
}

function LegacyTabsLayout() {
  const { t } = useI18n();
  const { colors, surfaces } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const { onTabFocus, animationKey } = useTabIconMotion();
  const setupVisible = useIsHomeSetupVisible();
  const tabBarOptions = createFloatingTabBarOptions(insets.bottom, colors);

  return (
    <FloatingTabSelectionProvider>
      <Tabs
        screenListeners={({ route }) => ({
          focus: () => {
            markTabNavigationFocus(route.name);
            onTabFocus(route.name);
          },
        })}
        screenOptions={({ navigation }) => ({
          headerShown: false,
          sceneStyle: surfaces.page,
          ...tabBarOptions,
          tabBarBackground: () => <FloatingTabBarBackground />,
          tabBarHideOnKeyboard: true,
          tabBarButton: (props) => (
            <MobileTabBarButton
              {...props}
              isNavigationFocused={navigation.isFocused}
            />
          ),
          tabBarLabel: ({ focused, color, children }) => (
            <Text
              allowFontScaling={Platform.OS !== "ios"}
              numberOfLines={1}
              style={[
                tabBarOptions.tabBarLabelStyle,
                { color, fontWeight: focused ? "700" : "600" },
              ]}
            >
              {children}
            </Text>
          ),
        })}
      >
        <Tabs.Screen
          name="nav"
          options={{
            title: t("navigation:tabs.home"),
            tabBarStyle: setupVisible
              ? [tabBarOptions.tabBarStyle, { display: "none" }]
              : tabBarOptions.tabBarStyle,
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
          options={({ navigation }) => ({
            title: t("navigation:tabs.library"),
            tabBarButton: (props) => (
              <MobileLibraryUploadTabButton
                {...props}
                isNavigationFocused={navigation.isFocused}
              />
            ),
            tabBarButtonTestID: "mobile-tab-library",
            tabBarIcon: ({ color, focused }) => (
              <MobileLibraryUploadTabIcon
                size={FLOATING_TAB_ICON_SIZE}
                color={color}
                active={focused}
                animationKey={animationKey("library")}
              />
            ),
          })}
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
      </Tabs>
    </FloatingTabSelectionProvider>
  );
}
