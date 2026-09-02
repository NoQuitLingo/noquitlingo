import "react-native-gesture-handler";
import {
  Stack,
  useGlobalSearchParams,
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
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef } from "react";
import { View, ActivityIndicator, AppState, Appearance } from "react-native";
import {
  useAuthStore,
  useCurrentUser,
  usePodcastStore,
  useSettingsStore,
} from "@lumoralingo/store";
import {
  initializeAuthRuntimeFromStorage,
  initializePlatformAdapters,
} from "../src/lib/platform-init";
import PlayerBar from "../src/components/PlayerBar";
import { NativeDialogHost, NativeNoticeHost } from "../src/components/ui";
import { PodcastPlaybackErrorAlert } from "../src/features/podcast/PodcastPlaybackErrorAlert";
import { audioService } from "../src/services/AudioService";
import { downloadService } from "../src/services/DownloadService";
import { notificationService } from "../src/services/NotificationService";
import { initAnalyticsTracker } from "../src/utils/analyticsTracker";
import {
  getMobileAuthGuardRedirect,
  getMobileAuthGuardRedirectRequestKey,
} from "../src/navigation/authGuard";
import { warmAuthenticatedSseHeader } from "../src/lib/sseAuthCache";
import { motionTokens } from "../src/styles/tokens";
import { MobileThemeScope, useMobileTheme } from "../src/theme";
import { reportMobileActionFailure } from "../src/utils/mobileActionFailure";
import { MobilePodcastActivityBridge } from "../src/currentActivity/MobilePodcastActivityBridge";
import { MobileRouteActivityBridge } from "../src/currentActivity/MobileRouteActivityBridge";
import { resetMobilePodcastActivityMetadata } from "../src/currentActivity/mobilePodcastActivityMetadata";
import { resetPodcastPlaybackContextSnapshot } from "../src/features/podcast/podcastPlaybackContextSnapshot";
import {
  resetCurrentActivityRuntime,
  useSemanticBackgroundActivitySources,
} from "@lumoralingo/shared/current-activity";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Create a client
const queryClient = new QueryClient();

// Initialize platform adapters EARLY
initializePlatformAdapters();
// Default to localhost for now, user can change later or we can detect
// setApiBaseUrl("http://localhost:8000");

// Keep the splash screen visible while we fetch resources
SplashScreen.setOptions({
  duration: motionTokens.duration.splash,
  fade: true,
});
void SplashScreen.preventAutoHideAsync().catch((error) => {
  reportMobileActionFailure(error, {
    operation: "app.splash_screen.keep_visible",
    severity: "warning",
  });
});

function RootContent() {
  useSemanticBackgroundActivitySources("mobile", "mobile");
  const { colors, surfaces } = useMobileTheme();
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
  const params = useGlobalSearchParams<{ mode?: string | string[] }>();
  const authMode = params.mode;
  const router = useRouter();
  const queryCacheScopeRef = useRef<string | null>(null);
  const authRedirectRequestRef = useRef<string | null>(null);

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
    void (async () => {
      await initializeAuthRuntimeFromStorage();
      await initializeAuth();
      void warmAuthenticatedSseHeader().catch((error) => {
        reportMobileActionFailure(error, {
          operation: "auth.sse_header.warm",
          severity: "warning",
        });
      });
    })().catch((error) => {
      reportMobileActionFailure(error, {
        operation: "auth.runtime.initialize",
      });
    });
    void audioService.init().catch((error) => {
      reportMobileActionFailure(error, {
        operation: "podcast.audio_service.initialize",
        severity: "warning",
      });
    });
    void downloadService.init().catch((error) => {
      reportMobileActionFailure(error, {
        operation: "podcast.download_service.initialize",
        severity: "warning",
      });
    });
    initAnalyticsTracker();

    // Sync podcast progress when app goes to background
    const subscription = AppState.addEventListener("change", (nextAppState) => {
      if (nextAppState.match(/inactive|background/)) {
        void audioService.checkpoint().catch((error) => {
          reportMobileActionFailure(error, {
            operation: "podcast.playback.background_checkpoint",
            severity: "warning",
          });
        });
      }
    });

    return () => {
      subscription.remove();
    };
  }, [initializeAuth]);

  useEffect(() => {
    void notificationService
      .syncDailyReminder(reminderTime, notificationsEnabled)
      .catch((error) => {
        reportMobileActionFailure(error, {
          operation: "notifications.daily_reminder.sync",
          severity: "warning",
        });
      });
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
      usePodcastStore.getState().reset();
      resetPodcastPlaybackContextSnapshot();
      resetMobilePodcastActivityMetadata();
      resetCurrentActivityRuntime();
      queryClient.clear();
      void audioService.unload().catch((error) => {
        reportMobileActionFailure(error, {
          operation: "podcast.playback.stop_for_account_change",
          severity: "warning",
        });
      });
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
    if (!isInitialized || !fontsLoaded) return;

    const redirectTarget = getMobileAuthGuardRedirect({
      hasUser: Boolean(user),
      segments,
      mode: authMode,
    });

    if (!redirectTarget) {
      authRedirectRequestRef.current = null;
      return;
    }

    const redirectRequestKey = getMobileAuthGuardRedirectRequestKey({
      hasUser: Boolean(user),
      segments,
      mode: authMode,
      redirectTarget,
    });
    if (authRedirectRequestRef.current === redirectRequestKey) return;
    authRedirectRequestRef.current = redirectRequestKey;

    if (redirectTarget) {
      router.replace(redirectTarget as never);
    }
  }, [user, segments, authMode, isInitialized, fontsLoaded, router]);

  useEffect(() => {
    if (fontsLoaded && isInitialized) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, isInitialized]);

  if (!fontsLoaded || !isInitialized) {
    return (
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaces.page}
      >
        <ActivityIndicator size="large" color={colors.text.primary} />
      </View>
    );
  }

  return (
    <View style={surfaces.appRoot}>
      <Stack
        screenOptions={{ headerShown: false, contentStyle: surfaces.page }}
      >
        <Stack.Screen name="nav" />
        <Stack.Screen name="(tabs)" dangerouslySingular />
        <Stack.Screen name="auth" />
        <Stack.Screen name="reading" />
        <Stack.Screen name="podcast" />
        <Stack.Screen name="audiobook" />
        <Stack.Screen name="performance" />
        <Stack.Screen name="voice" />
        <Stack.Screen name="voice-lab" />
        <Stack.Screen name="sources" />
        <Stack.Screen
          name="settings"
          options={{ animation: "slide_from_right" }}
        />
        <Stack.Screen name="sentence-study" />
        <Stack.Screen name="review-queue" />
        <Stack.Screen name="weak-points" />
        <Stack.Screen name="debug/design-system" />
        <Stack.Screen name="study/[id]" />
        <Stack.Screen name="books" />
        <Stack.Screen name="books/[filename]" />
        <Stack.Screen name="player/[sourceType]/[contentId]" />
      </Stack>
      <MobileRouteActivityBridge />
      <MobilePodcastActivityBridge />
      <PodcastPlaybackErrorAlert />
      <NativeDialogHost />
      <NativeNoticeHost />
      <PlayerBar />
    </View>
  );
}

function MobileThemeStatusBar() {
  const { colorScheme } = useMobileTheme();

  useEffect(() => {
    Appearance.setColorScheme(colorScheme);
  }, [colorScheme]);

  return <StatusBar style={colorScheme === "dark" ? "light" : "dark"} />;
}

function ThemedRootContent() {
  const theme = useSettingsStore((state) => state.theme);

  return (
    <MobileThemeScope theme={theme} style={{ flex: 1 }}>
      <MobileThemeStatusBar />
      <RootContent />
    </MobileThemeScope>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryClientProvider client={queryClient}>
        <SafeAreaProvider>
          <ThemedRootContent />
        </SafeAreaProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
