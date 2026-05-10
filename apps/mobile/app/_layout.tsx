import "react-native-gesture-handler";
import {
  Stack,
  useLocalSearchParams,
  useRouter,
  useSegments,
} from "expo-router";
import "../global.css";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import {
  useFonts,
  Merriweather_400Regular,
  Merriweather_700Bold,
} from "@expo-google-fonts/merriweather";
import {
  JetBrainsMono_400Regular,
  JetBrainsMono_700Bold,
} from "@expo-google-fonts/jetbrains-mono";
import { Inter_400Regular, Inter_700Bold } from "@expo-google-fonts/inter";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useRef } from "react";
import { View, ActivityIndicator, AppState } from "react-native";
import {
  useAuthStore,
  useCurrentUser,
  useSettingsStore,
} from "@lumoralingo/store";
import {
  initializeAuthRuntimeFromStorage,
  initializePlatformAdapters,
} from "../src/lib/platform-init";
import PlayerBar from "../src/components/PlayerBar";
import { audioService } from "../src/services/AudioService";
import { downloadService } from "../src/services/DownloadService";
import { notificationService } from "../src/services/NotificationService";
import { initAnalyticsTracker } from "../src/utils/analyticsTracker";
import { getMobileAuthGuardRedirect } from "../src/navigation/authGuard";
import { warmAuthenticatedSseHeader } from "../src/lib/sseAuthCache";
import { surfaceStyles } from "../src/styles/surfaces";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Create a client
const queryClient = new QueryClient();

// Initialize platform adapters EARLY
initializePlatformAdapters();
// Default to localhost for now, user can change later or we can detect
// setApiBaseUrl("http://localhost:8000");

// Keep the splash screen visible while we fetch resources
SplashScreen.preventAutoHideAsync();

function RootContent() {
  const isInitialized = useAuthStore((state) => state.isInitialized);
  const initializeAuth = useAuthStore((state) => state._initialize);
  const user = useCurrentUser();
  const notificationsEnabled = useSettingsStore(
    (state) => state.notificationsEnabled,
  );
  const reminderTime = useSettingsStore((state) => state.reminderTime);
  const backendOverrideEnabled = useSettingsStore(
    (state) => state.backendOverrideEnabled,
  );
  const backendBaseUrl = useSettingsStore((state) => state.backendBaseUrl);
  const segments = useSegments();
  const params = useLocalSearchParams<{ mode?: string | string[] }>();
  const authMode = params.mode;
  const router = useRouter();
  const queryCacheScopeRef = useRef<string | null>(null);
  const isReadingBenchmarkRoute = segments[0] === "reading-benchmark";

  // Load Fonts
  const [fontsLoaded] = useFonts({
    Merriweather: Merriweather_400Regular,
    "Merriweather-Bold": Merriweather_700Bold,
    "JetBrains Mono": JetBrainsMono_400Regular,
    "JetBrains Mono-Bold": JetBrainsMono_700Bold,
    Inter: Inter_400Regular,
    "Inter-Bold": Inter_700Bold,
  });

  // Init Auth & Services & AppState Listener
  useEffect(() => {
    if (isReadingBenchmarkRoute) {
      return undefined;
    }

    void (async () => {
      await initializeAuthRuntimeFromStorage();
      await initializeAuth();
      void warmAuthenticatedSseHeader();
    })();
    audioService.init();
    downloadService.init();
    initAnalyticsTracker();

    // Sync podcast progress when app goes to background
    const subscription = AppState.addEventListener("change", (nextAppState) => {
      if (nextAppState.match(/inactive|background/)) {
        audioService.checkpoint();
      }
    });

    return () => {
      subscription.remove();
    };
  }, [initializeAuth, isReadingBenchmarkRoute]);

  useEffect(() => {
    void notificationService.syncDailyReminder(
      reminderTime,
      notificationsEnabled,
    );
  }, [reminderTime, notificationsEnabled]);

  useEffect(() => {
    if (!isInitialized) return;

    const backendScope = backendOverrideEnabled
      ? backendBaseUrl.trim()
      : "default-backend";
    const nextScope = `${user?.id ?? "anonymous"}:${user?.email ?? ""}:${backendScope}`;
    const previousScope = queryCacheScopeRef.current;
    queryCacheScopeRef.current = nextScope;

    if (previousScope !== null && previousScope !== nextScope) {
      queryClient.clear();
    }
  }, [
    backendBaseUrl,
    backendOverrideEnabled,
    isInitialized,
    user?.email,
    user?.id,
  ]);

  // Auth Guard
  useEffect(() => {
    if (isReadingBenchmarkRoute) return;
    if (!isInitialized || !fontsLoaded) return;

    const redirectTarget = getMobileAuthGuardRedirect({
      hasUser: Boolean(user),
      segments,
      mode: authMode,
    });

    if (redirectTarget) {
      router.replace(redirectTarget as never);
    }
  }, [user, segments, authMode, isInitialized, fontsLoaded, isReadingBenchmarkRoute]);

  useEffect(() => {
    if (fontsLoaded && (isInitialized || isReadingBenchmarkRoute)) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, isInitialized, isReadingBenchmarkRoute]);

  if (!fontsLoaded || (!isInitialized && !isReadingBenchmarkRoute)) {
    return (
      <View
        className="flex-1 justify-center items-center bg-bg-base"
        style={surfaceStyles.page}
      >
        <ActivityIndicator size="large" color="#1b1f24" />
      </View>
    );
  }

  return (
    <View style={surfaceStyles.appRoot}>
      <Stack
        screenOptions={{ headerShown: false, contentStyle: surfaceStyles.page }}
      >
        <Stack.Screen name="nav" />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="auth" />
        <Stack.Screen name="reading" />
        <Stack.Screen name="podcast" />
        <Stack.Screen name="audiobook" />
        <Stack.Screen name="performance" />
        <Stack.Screen name="voice" />
        <Stack.Screen name="voice-lab" />
        <Stack.Screen name="sources" />
        <Stack.Screen name="sentence-study" />
        <Stack.Screen name="reading-benchmark" />
        <Stack.Screen name="review-queue" />
        <Stack.Screen name="weak-points" />
        <Stack.Screen name="study/[id]" />
        <Stack.Screen name="books" />
        <Stack.Screen name="books/[filename]" />
        <Stack.Screen name="player/[sourceType]/[contentId]" />
      </Stack>
      <PlayerBar />
    </View>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={surfaceStyles.appRoot}>
      <QueryClientProvider client={queryClient}>
        <SafeAreaProvider>
          <RootContent />
        </SafeAreaProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
