import { Tabs } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Home,
  BookOpen,
  Compass,
  ListChecks,
  BarChart2,
  Settings,
} from "lucide-react-native";

export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const bottomInset = Math.max(insets.bottom, 4);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: "#f9fafb",
          borderTopColor: "#e8ebf0",
          borderTopWidth: 1,
          paddingTop: 4,
          paddingBottom: bottomInset,
          height: 56 + bottomInset,
          elevation: 0,
          shadowOpacity: 0,
        },
        tabBarItemStyle: {
          borderRadius: 10,
          marginHorizontal: 2,
          marginVertical: 0,
        },
        tabBarActiveBackgroundColor: "#1b1f24",
        tabBarActiveTintColor: "#ffffff",
        tabBarInactiveTintColor: "#6b7280",
        tabBarLabelStyle: {
          fontFamily: "Inter",
          fontSize: 10,
          fontWeight: "600",
          marginBottom: 0,
        },
        tabBarIconStyle: {
          marginTop: 0,
        },
        tabBarHideOnKeyboard: true,
      }}
    >
      <Tabs.Screen
        name="nav"
        options={{
          title: "Home",
          tabBarIcon: ({ color }) => <Home size={16} color={color} />,
        }}
      />
      <Tabs.Screen
        name="library"
        options={{
          title: "Library",
          tabBarIcon: ({ color }) => <BookOpen size={16} color={color} />,
        }}
      />
      <Tabs.Screen
        name="discover"
        options={{
          title: "Discover",
          tabBarIcon: ({ color }) => <Compass size={16} color={color} />,
        }}
      />
      <Tabs.Screen
        name="index"
        options={{
          title: "Review",
          tabBarIcon: ({ color }) => <ListChecks size={16} color={color} />,
        }}
      />
      <Tabs.Screen
        name="stats"
        options={{
          title: "Stats",
          tabBarIcon: ({ color }) => <BarChart2 size={16} color={color} />,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: "Settings",
          tabBarIcon: ({ color }) => <Settings size={16} color={color} />,
        }}
      />

      <Tabs.Screen name="dictionary" options={{ href: null }} />
      <Tabs.Screen name="podcast" options={{ href: null }} />
      <Tabs.Screen name="audiobook" options={{ href: null }} />
      <Tabs.Screen name="voice" options={{ href: null }} />
    </Tabs>
  );
}

