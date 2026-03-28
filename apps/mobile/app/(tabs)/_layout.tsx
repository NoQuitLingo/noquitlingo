import { Tabs } from "expo-router";
import {
  Home,
  BookOpen,
  Compass,
  ListChecks,
  BarChart2,
  Settings,
} from "lucide-react-native";

export default function TabsLayout() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: "#f4f5f7",
          borderTopColor: "#dde1e7",
          borderTopWidth: 1,
          paddingTop: 6,
          paddingBottom: 8,
          height: 68,
        },
        tabBarItemStyle: {
          borderRadius: 12,
          marginHorizontal: 2,
          marginVertical: 4,
        },
        tabBarActiveBackgroundColor: "#1b1f24",
        tabBarActiveTintColor: "#ffffff",
        tabBarInactiveTintColor: "#6b7280",
        tabBarLabelStyle: {
          fontFamily: "Inter",
          fontSize: 10,
          fontWeight: "600",
          marginBottom: 1,
        },
        tabBarIconStyle: {
          marginTop: 1,
        },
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

