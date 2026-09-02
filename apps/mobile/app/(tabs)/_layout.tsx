import { Tabs } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Home,
  BookOpen,
  ListChecks,
  BarChart2,
  Settings,
} from "lucide-react-native";
import {
  FLOATING_TAB_ICON_SIZE,
  createFloatingTabBarOptions,
} from "../../src/navigation/tabBarStyle";

import { useMobileTheme } from "../../src/theme/mobileThemeContext";
export default function TabsLayout() {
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
      }}
    >
      <Tabs.Screen
        name="nav"
        options={{
          title: "Home",
          tabBarIcon: ({ color }) => (
            <Home size={FLOATING_TAB_ICON_SIZE} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="sources"
        options={{
          title: "Sources",
          tabBarIcon: ({ color }) => (
            <BookOpen size={FLOATING_TAB_ICON_SIZE} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="index"
        options={{
          title: "Review",
          tabBarIcon: ({ color }) => (
            <ListChecks size={FLOATING_TAB_ICON_SIZE} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="stats"
        options={{
          title: "Stats",
          tabBarIcon: ({ color }) => (
            <BarChart2 size={FLOATING_TAB_ICON_SIZE} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: "Settings",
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
