import "react-native-gesture-handler";
import {
  DarkTheme,
  DefaultTheme,
  Stack,
  ThemeProvider,
  useGlobalSearchParams,
  usePathname,
  useSegments,
} from "expo-router";
import "../global.css";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import {
  MobileWindowInsetProvider,
  useBoundedViewport,
  useMiniPlayerHeight,
  useMobileOverlayLayout,
  useUploadClearance,
} from "../src/lib/mobileWindowInsets";
// Package-root imports make Metro bundle every weight and style.
import { Merriweather_400Regular } from "@expo-google-fonts/merriweather/400Regular";
import { Merriweather_700Bold } from "@expo-google-fonts/merriweather/700Bold";
import { useFonts } from "@expo-google-fonts/merriweather/useFonts";
import { JetBrainsMono_400Regular } from "@expo-google-fonts/jetbrains-mono/400Regular";
import { JetBrainsMono_700Bold } from "@expo-google-fonts/jetbrains-mono/700Bold";
import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_700Bold } from "@expo-google-fonts/inter/700Bold";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useLocales } from "expo-localization";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { View, ActivityIndicator, AppState, Platform } from "react-native";
import type { I18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider, useI18n } from "@noquitlingo/i18n/react";
import {
  useAuthStore,
  useCurrentUser,
  usePodcastStore,
  useSettingsStore,
  waitForSettingsStoreHydration,
} from "@noquitlingo/store";
import {
  initializeAuthRuntimeFromStorage,
  initializePlatformAdapters,
  waitForMobilePreferenceLocalWrites,
} from "../src/lib/platform-init";
import PlayerBar from "../src/components/PlayerBar";
import { CurrentPodcastArtworkProvider } from "../src/features/podcast/CurrentPodcastArtwork";
import { getNormalPlayerPresentation } from "../src/features/player/normalPlayerPresentation";
import { MobileLiveAssistantEntry } from "../src/features/voice/mobileLiveAssistantEntry";
import {
  PlayerCoverTransitionProvider,
  PlayerFeedbackFrame,
  PlayerSurfaceHost,
} from "../src/features/player/PlayerCoverTransition";
import { BookFinaleProvider } from "../src/features/reading/native/BookFinaleProvider";
import { isLocalDictionaryAvailable } from "../modules/local-dictionaries";
import {
  isTabNavigatorPath,
  shouldHideGlobalPlayerBar,
} from "../src/navigation/routes";
import { NativeDialogHost } from "../src/components/ui";
import { ReauthenticationNoticeHost } from "../src/features/auth/reauthentication-notice-host";
import { PodcastPlaybackErrorAlert } from "../src/features/podcast/PodcastPlaybackErrorAlert";
import {
  offerDownloadedPodcastReloadRecovery,
  reloadWithDownloadedPodcastRecovery,
} from "../src/features/podcast/podcastLocaleReloadRecovery";
import { audioService } from "../src/services/AudioService";
import { NanoPreparationHost } from "../src/services/NanoPreparationHost";
import { audiobookPlaybackService } from "../src/services/AudiobookPlaybackService";
import { downloadService } from "../src/services/DownloadService";
import { notificationService } from "../src/services/NotificationService";
import { audiobookDownloadService } from "../src/services/AudiobookDownloadService";
import { initAnalyticsTracker } from "../src/utils/analyticsTracker";
import {
  getMobileAuthGuardRedirect,
  getMobileAuthGuardRedirectRequestKey,
  isMobileStandaloneLookupRoute,
} from "../src/navigation/authGuard";
import { useMobileAuthRedirect } from "../src/navigation/useMobileAuthRedirect";
import { warmAuthenticatedSseHeader } from "../src/lib/sseAuthCache";
import { startMobileQueryLifecycle } from "../src/lib/queryLifecycle";
import { bindAiConsentSync } from "../src/features/ai-consent/offlineAiConsent";
import { startMobileUsageAnalytics } from "../src/telemetry/admission";
import { AnalyticsInvitationHost } from "../src/telemetry/AnalyticsInvitationHost";
import {
  ApkUpdateHost,
  ApkUpdateProvider,
} from "../src/features/updates/ApkUpdates";
import { setMobileActiveUseVisible } from "../src/telemetry/invitationActivity";
import { getMobileClientCache } from "../src/lib/mobileClientCache";
import { bindClientReadQueryCache } from "@noquitlingo/shared";
import {
  hasPendingHomeIntro,
  useIsHomeSetupVisible,
} from "../src/features/nav/useHomeSetup";
import { bindMobileClientReadDiagnostics } from "../src/features/diagnostics/clientReadDiagnostics";
import { bindMobileLibraryReadDiagnostics } from "../src/features/diagnostics/libraryReadDiagnostics";
import { bindMobileClientReadStorageProbe } from "../src/features/diagnostics/clientReadStorageProbe";
import { motionTokens } from "../src/styles/tokens";
import { settingsTransition } from "../src/navigation/settingsTransition";
import { MobileAppThemeScope, useMobileTheme } from "../src/theme";
import { reportMobileActionFailure } from "../src/utils/mobileActionFailure";
import { MobilePodcastActivityBridge } from "../src/currentActivity/MobilePodcastActivityBridge";
import { MobileAudiobookActivityBridge } from "../src/currentActivity/MobileAudiobookActivityBridge";
import { MobileContentUploadProvider } from "../src/features/content-upload/MobileContentUploadProvider";
import { MobileContentUploadProgressBubble } from "../src/features/content-upload/MobileContentUploadProgressBubble";
import { MobileRouteActivityBridge } from "../src/currentActivity/MobileRouteActivityBridge";
import { resetMobilePodcastActivityMetadata } from "../src/currentActivity/mobilePodcastActivityMetadata";
import { resetPodcastPlaybackContextSnapshot } from "../src/features/podcast/podcastPlaybackContextSnapshot";
import {
  resetMobileOcrRuntime,
  resetMobileComicOcrRuntime,
} from "../src/features/visual-reading/comicApi";
import { useFeatureEnabled } from "../src/hooks/useFeatureEnabled";
import {
  resetCurrentActivityRuntime,
  useSemanticBackgroundActivitySources,
} from "@noquitlingo/shared/current-activity";

import { markStartupPhase } from "../src/features/diagnostics/startupTimeline";
import { createReadyShellSplashHandoff } from "../src/utils/readyShellSplash";
import { useExternalLookupRouting } from "../src/features/dictionary/useExternalLookupRouting";
import { NativeLookupProjectionHost } from "../src/features/dictionary/NativeLookupProjectionHost";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  getMobileI18nRuntime,
  initializeMobileI18n,
  MobileLayoutDirectionRestartError,
  synchronizeMobileUiLocale,
} from "../src/i18n/mobileI18n";
import { MobileLayoutDirectionRecovery } from "../src/i18n/MobileLayoutDirectionRecovery";

markStartupPhase("root-module");
// Create a client
const queryClient = new QueryClient();

// Initialize platform adapters and the first-paint locale before app content.
initializePlatformAdapters();
markStartupPhase("platform-ready");
const mobileI18nBootstrap = initializeMobileI18n();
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

function MobileGlobalFeedbackHosts() {
  const pathname = usePathname();
  const { review_workspace } = useGlobalSearchParams<{
    review_workspace?: string | string[];
  }>();
  const segments = useSegments();
  const playerHeight = useMiniPlayerHeight();
  const setupVisible = useIsHomeSetupVisible();
  const isTabScreen = !setupVisible && isTabNavigatorPath(pathname, segments);
  const { insets, bottomOffset: playerOffset } =
    useMobileOverlayLayout(isTabScreen);
  const bottomOffset =
    playerOffset +
    (isTabScreen ? 12 : 0) +
    (playerHeight > 0 && !shouldHideGlobalPlayerBar(pathname, review_workspace)
      ? playerHeight + 18
      : 0);
  const uploadClearance = useUploadClearance();
  const hasAccount = useAuthStore((state) => Boolean(state.user));
  const showUploadFeedback =
    hasAccount && !setupVisible && !pathname.startsWith("/auth/");
  const upload = showUploadFeedback ? (
    <MobileContentUploadProgressBubble bottomOffset={bottomOffset} />
  ) : null;
  const noticeBottomOffset =
    bottomOffset + (showUploadFeedback ? uploadClearance : 0);

  return (
    <SafeAreaInsetsContext.Provider value={insets}>
      <ReauthenticationNoticeHost bottomOffset={noticeBottomOffset} />
      {upload && Platform.OS === "ios" ? (
        <PlayerFeedbackFrame
          overPlayer={
            pathname === "/podcast/player" ||
            pathname.startsWith("/audiobook/listen/")
          }
        >
          {upload}
        </PlayerFeedbackFrame>
      ) : (
        upload
      )}
    </SafeAreaInsetsContext.Provider>
  );
}

function offlineAudiobookRoute(pathname: string): {
  eligible: boolean;
  bookId: string | null;
} {
  if (pathname === "/audiobook" || pathname === "/audiobook/") {
    return { eligible: true, bookId: null };
  }
  const details = /^\/audiobook\/([^/]+)\/?$/.exec(pathname);
  const listening = /^\/audiobook\/listen\/([^/]+)\/?$/.exec(pathname);
  const player = /^\/player\/audiobook\/([^/]+)\/?$/.exec(pathname);
  const encodedBookId = details?.[1] ?? listening?.[1] ?? player?.[1];
  if (!encodedBookId) return { eligible: false, bookId: null };
  try {
    return { eligible: true, bookId: decodeURIComponent(encodedBookId) };
  } catch {
    return { eligible: false, bookId: null };
  }
}

function RootContent() {
  const comicsEnabled = useFeatureEnabled("comics", "comic-ocr-runtime");
  useEffect(() => {
    if (!comicsEnabled) resetMobileComicOcrRuntime();
  }, [comicsEnabled]);
  const clientReadStorageProbeStarted = useRef(false);
  useEffect(
    () => bindClientReadQueryCache(queryClient, getMobileClientCache()),
    [],
  );
  useEffect(() => bindAiConsentSync(getMobileClientCache(), queryClient), []);
  useEffect(
    () => bindMobileClientReadDiagnostics(queryClient, getMobileClientCache()),
    [],
  );
  useEffect(
    () => bindMobileLibraryReadDiagnostics(queryClient, getMobileClientCache()),
    [],
  );
  useEffect(
    () =>
      bindMobileClientReadStorageProbe(
        getMobileClientCache(),
        clientReadStorageProbeStarted,
      ),
    [],
  );
  useSemanticBackgroundActivitySources("mobile", "mobile");
  const { locale } = useI18n();
  const noticePathname = usePathname();
  useEffect(() => {
    if (noticePathname === "/nav")
      markStartupPhase("home-route-selected", false);
    if (noticePathname === "/library")
      markStartupPhase("books-route-selected", false);
  }, [noticePathname]);
  const { colors, colorScheme, surfaces } = useMobileTheme();
  // iOS reveals the native stack between rounded cards during push/pop.
  // Screen contentStyle alone doesn't paint that backing surface.
  const navigationTheme = useMemo(() => {
    const base = colorScheme === "dark" ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: { ...base.colors, background: colors.surface.canvas },
    };
  }, [colorScheme, colors.surface.canvas]);
  const isInitialized = useAuthStore((state) => state.isInitialized);
  const isAuthLoading = useAuthStore((state) => state.isLoading);
  const authSessionScope = useAuthStore((state) => state.sessionScope);
  const initializeAuth = useAuthStore((state) => state._initialize);
  const user = useCurrentUser();
  const notificationsEnabled = useSettingsStore(
    (state) => state.notificationsEnabled,
  );
  const reminderTime = useSettingsStore((state) => state.reminderTime);
  const segments = useSegments();
  const params = useGlobalSearchParams<{ mode?: string | string[] }>();
  const authMode = params.mode;
  const redirectForAuth = useMobileAuthRedirect();
  const queryCacheScopeRef = useRef<string | null>(null);
  const authRedirectRequestRef = useRef<string | null>(null);
  const offlineRoute = offlineAudiobookRoute(noticePathname);
  const offlineAdmissionKey = `${authSessionScope ?? "unbound"}\u0000${noticePathname}`;
  const [offlineAdmission, setOfflineAdmission] = useState<{
    key: string;
    status: "checking" | "allowed" | "denied" | "not-applicable";
  }>({ key: "", status: "not-applicable" });
  const effectiveOfflineAdmission =
    offlineAdmission.key === offlineAdmissionKey
      ? offlineAdmission.status
      : "checking";

  useEffect(() => {
    let cancelled = false;
    if (user) {
      setOfflineAdmission({
        key: offlineAdmissionKey,
        status: "not-applicable",
      });
      void audiobookDownloadService.restoreOfflineAdmission();
      return;
    }
    if (!offlineRoute.eligible) {
      setOfflineAdmission({
        key: offlineAdmissionKey,
        status: "not-applicable",
      });
      return;
    }
    setOfflineAdmission({ key: offlineAdmissionKey, status: "checking" });
    void audiobookDownloadService
      .hasOfflineAdmission(offlineRoute.bookId)
      .then((allowed) => {
        if (!cancelled) {
          setOfflineAdmission({
            key: offlineAdmissionKey,
            status: allowed ? "allowed" : "denied",
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOfflineAdmission({ key: offlineAdmissionKey, status: "denied" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    authSessionScope,
    offlineAdmissionKey,
    offlineRoute.bookId,
    offlineRoute.eligible,
    user,
  ]);

  // Load Fonts
  const [fontsLoaded] = useFonts({
    Merriweather: Merriweather_400Regular,
    "Merriweather-Bold": Merriweather_700Bold,
    "JetBrains Mono": JetBrainsMono_400Regular,
    "JetBrains Mono-Bold": JetBrainsMono_700Bold,
    Inter: Inter_400Regular,
    "Inter-Bold": Inter_700Bold,
  });
  const hasPendingExternalLookup = useExternalLookupRouting(fontsLoaded);

  useEffect(() => {
    markStartupPhase("root-content-mount");
  }, []);
  useEffect(() => {
    if (fontsLoaded) markStartupPhase("fonts-ready");
  }, [fontsLoaded]);

  // Init Auth & Services & AppState Listener
  useEffect(() => {
    const stopQueryLifecycle = startMobileQueryLifecycle();
    void (async () => {
      markStartupPhase("auth-runtime-start");
      await initializeAuthRuntimeFromStorage();
      markStartupPhase("auth-runtime-ready");
      await initializeAuth();
      markStartupPhase("auth-initialize-ready");
      void offerDownloadedPodcastReloadRecovery().catch((error) => {
        reportMobileActionFailure(error, {
          operation: "podcast.locale_reload.offer_recovery",
          severity: "warning",
        });
      });
      await audiobookPlaybackService.init().catch((error) => {
        reportMobileActionFailure(error, {
          operation: "audiobook.audio_service.initialize",
          severity: "warning",
        });
      });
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

    // Reconcile native elapsed playback before foreground resumes or functional
    // progress reconciliation yields. Reuse this listener; never keep JS awake.
    setMobileActiveUseVisible(AppState.currentState === "active");
    const subscription = AppState.addEventListener("change", (nextAppState) => {
      setMobileActiveUseVisible(nextAppState === "active");
      if (nextAppState.match(/inactive|background/)) {
        void audioService.checkpoint().catch((error) => {
          reportMobileActionFailure(error, {
            operation: "podcast.playback.background_checkpoint",
            severity: "warning",
          });
        });
        void audiobookPlaybackService.checkpoint().catch((error) => {
          reportMobileActionFailure(error, {
            operation: "audiobook.playback.background_checkpoint",
            severity: "warning",
          });
        });
      }
    });

    return () => {
      subscription.remove();
      setMobileActiveUseVisible(false);
      stopQueryLifecycle();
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
  }, [locale, reminderTime, notificationsEnabled]);

  useEffect(() => {
    const synchronize = () => {
      const state = useAuthStore.getState();
      const nextScope = `${state.sessionScope ?? "unbound"}:${state.user?.id ?? "anonymous"}`;
      const previousScope = queryCacheScopeRef.current;
      queryCacheScopeRef.current = nextScope;

      if (previousScope !== null && previousScope !== nextScope) {
        usePodcastStore.getState().reset();
        resetPodcastPlaybackContextSnapshot();
        resetMobilePodcastActivityMetadata();
        resetCurrentActivityRuntime();
        resetMobileOcrRuntime();
        queryClient.clear();
        void audioService.unload().catch((error) => {
          reportMobileActionFailure(error, {
            operation: "podcast.playback.stop_for_account_change",
            severity: "warning",
          });
        });
      }
    };
    synchronize();
    return useAuthStore.subscribe(synchronize);
  }, []);

  // Auth Guard
  useEffect(() => {
    if (!fontsLoaded) return;
    // This route starts with device-only capabilities, including while the
    // first session resolves. Its owner separately requires remote admission.
    if (hasPendingExternalLookup || isMobileStandaloneLookupRoute(segments)) {
      authRedirectRequestRef.current = null;
      return;
    }
    if (!isInitialized) return;
    // Only this exact device-only page bypasses remote auth; account/server
    // settings retain their existing guards and never mount here.
    if (
      isLocalDictionaryAvailable() &&
      segments.join("/") === "settings/device-dictionaries"
    ) {
      authRedirectRequestRef.current = null;
      return;
    }
    if (isAuthLoading && !user) return;
    if (
      !user &&
      offlineRoute.eligible &&
      effectiveOfflineAdmission === "checking"
    ) {
      return;
    }
    if (
      !user &&
      offlineRoute.eligible &&
      effectiveOfflineAdmission === "allowed"
    ) {
      authRedirectRequestRef.current = null;
      return;
    }

    const redirectTarget = getMobileAuthGuardRedirect({
      hasUser: Boolean(user),
      requiresVerification: Boolean(
        user?.email_verification_required && user.is_verified !== true,
      ),
      homeIntroPending:
        Boolean(user) &&
        segments[0] === "auth" &&
        hasPendingHomeIntro(authSessionScope),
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
    if (redirectForAuth(redirectTarget)) {
      authRedirectRequestRef.current = redirectRequestKey;
    }
  }, [
    user,
    authSessionScope,
    segments,
    authMode,
    isInitialized,
    isAuthLoading,
    fontsLoaded,
    hasPendingExternalLookup,
    redirectForAuth,
    offlineRoute.eligible,
    effectiveOfflineAdmission,
  ]);

  const onReadyShellLayout = useMemo(
    () =>
      createReadyShellSplashHandoff(
        () => SplashScreen.hideAsync(),
        (error) =>
          reportMobileActionFailure(error, {
            operation: "app.splash_screen.hide",
            severity: "warning",
          }),
      ),
    [],
  );

  if (
    !fontsLoaded ||
    (!isInitialized &&
      !isMobileStandaloneLookupRoute(segments) &&
      !hasPendingExternalLookup)
  ) {
    return (
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaces.page}
      >
        <ActivityIndicator size="large" color={colors.text.primary} />
      </View>
    );
  }

  // The root index is a redirect with no native content. On iOS its empty
  // layout precedes the first real route by an entire navigation commit.
  const redirecting = Platform.OS === "ios" && !segments[0];
  const shell = (
    <ReadyAppShell onLayout={redirecting ? undefined : onReadyShellLayout} />
  );
  return Platform.OS === "ios" ? (
    <ThemeProvider value={navigationTheme}>{shell}</ThemeProvider>
  ) : (
    <ApkUpdateProvider>{shell}</ApkUpdateProvider>
  );
}

// Auth/route guards update on every navigation. Keep those updates from
// rebuilding the navigator, retained screens and global artwork providers.
const ReadyAppShell = memo(function ReadyAppShell({
  onLayout,
}: {
  onLayout?: () => void;
}) {
  const { surfaces } = useMobileTheme();
  // Optional composition starts after the ready shell, never gates its paint.
  useEffect(() => startMobileUsageAnalytics(), []);
  const requiresVerification = useAuthStore((state) =>
    Boolean(
      state.user?.email_verification_required &&
      state.user.is_verified !== true,
    ),
  );
  const bounded = useBoundedViewport();
  const playerStackOptions = ({ route }: { route: { params?: object } }) => {
    // The native card has no body: the full player lives above the stack.
    // Keep its source painted while either a direct open or a mini-player
    // flight mounts and measures the destination.
    const target = route.params as { screen?: string } | undefined;
    const player =
      Platform.OS === "ios" &&
      (target?.screen === "player" || target?.screen === "listen/[bookId]");
    return {
      animation: bounded && player ? ("fade" as const) : ("none" as const),
      ...(bounded && player && { animationDuration: 160 }),
      presentation: getNormalPlayerPresentation(Platform.OS).presentation,
      contentStyle:
        Platform.OS === "ios" && !player
          ? surfaces.page
          : { backgroundColor: "transparent" },
    };
  };
  return (
    <MobileContentUploadProvider>
      <BookFinaleProvider>
        <CurrentPodcastArtworkProvider>
          <PlayerCoverTransitionProvider>
            <View style={surfaces.appRoot}>
              <MobileLiveAssistantEntry enabled={!requiresVerification}>
                <Stack
                  screenOptions={{
                    headerShown: false,
                    contentStyle: surfaces.page,
                  }}
                >
                  <Stack.Screen name="auth" />
                  <Stack.Screen name="dictionary" />
                  <Stack.Protected guard={!requiresVerification}>
                    {/* Expo auto-adds undeclared routes outside protected groups.
                      Keep every root learning route inside this boundary. */}
                    <Stack.Screen name="index" />
                    <Stack.Screen name="comic/index" />
                    <Stack.Screen name="comic/[itemId]" />
                    <Stack.Screen name="pdf/[itemId]" />
                    <Stack.Screen name="pdf-visual/[itemId]" />
                    <Stack.Screen name="pdf-webview/[itemId]" />
                    <Stack.Screen name="review/podcast-clips" />
                    <Stack.Screen name="review/podcast/[itemId]" />
                    <Stack.Screen name="nav" />
                    <Stack.Screen
                      name="welcome"
                      options={{ animation: "none" }}
                    />
                    <Stack.Screen
                      name="(tabs)"
                      dangerouslySingular
                      options={bounded ? { animation: "none" } : undefined}
                    />
                    <Stack.Screen name="reading" />
                    {/* Keep the cover destination still while the full player lands. */}
                    <Stack.Screen name="podcast" options={playerStackOptions} />
                    <Stack.Screen
                      name="audiobook"
                      options={playerStackOptions}
                    />
                    <Stack.Screen name="performance" />
                    <Stack.Screen name="voice" />
                    <Stack.Screen name="voice-lab" />
                    <Stack.Protected guard={__DEV__}>
                      <Stack.Screen name="assistant-lab" />
                    </Stack.Protected>
                    <Stack.Screen
                      name="settings"
                      options={settingsTransition}
                    />
                    <Stack.Screen name="sentence-study" />
                    <Stack.Screen name="debug/design-system" />
                    <Stack.Screen name="study/[id]" />
                    <Stack.Screen name="books" />
                    <Stack.Screen name="books/[filename]" />
                    <Stack.Screen name="player/[sourceType]/[contentId]" />
                  </Stack.Protected>
                </Stack>
                {onLayout ? (
                  <View
                    pointerEvents="none"
                    style={{ position: "absolute", width: 1, height: 1 }}
                    onLayout={onLayout}
                  />
                ) : null}
                {/* Add Account can request an invitation even during verification. */}
                <NativeDialogHost />
                {!requiresVerification ? (
                  <>
                    <NanoPreparationHost />
                    <PlayerSurfaceHost />
                    <MobileRouteActivityBridge />
                    <MobilePodcastActivityBridge />
                    <MobileAudiobookActivityBridge />
                    <PodcastPlaybackErrorAlert />
                    <ApkUpdateHost />
                    <AnalyticsInvitationHost />
                    <MobileGlobalFeedbackHosts />
                    <PlayerBar />
                  </>
                ) : null}
              </MobileLiveAssistantEntry>
            </View>
          </PlayerCoverTransitionProvider>
        </CurrentPodcastArtworkProvider>
      </BookFinaleProvider>
    </MobileContentUploadProvider>
  );
});

function MobileThemeStatusBar() {
  const { colorScheme } = useMobileTheme();

  return <StatusBar style={colorScheme === "dark" ? "light" : "dark"} />;
}

function ThemedRootContent() {
  const theme = useSettingsStore((state) => state.theme);

  return (
    <MobileAppThemeScope preference={theme} style={{ flex: 1 }}>
      <MobileThemeStatusBar />
      <NativeLookupProjectionHost />
      <RootContent />
    </MobileAppThemeScope>
  );
}

function LocaleSynchronizedApp() {
  const localePreference = useSettingsStore(
    (state) => state.uiLocalePreference,
  );
  const locales = useLocales();
  const preferredLanguages = useMemo(
    () => locales.map((locale) => locale.languageTag),
    [locales],
  );
  const preferredLanguagesKey = preferredLanguages.join("\u0000");

  useEffect(() => {
    let current = true;
    void (async () => {
      // The first render can still contain Zustand's default `system`. Never
      // overwrite the synchronous bootstrap locale with that unhydrated value,
      // or tear down React before an account's pending locale edit is durable.
      await waitForSettingsStoreHydration();
      await waitForMobilePreferenceLocalWrites();
      if (!current) return;
      await synchronizeMobileUiLocale(
        useSettingsStore.getState().uiLocalePreference,
        {
          preferredLanguages,
          reloadApp: reloadWithDownloadedPodcastRecovery,
          isCurrent: () => current,
        },
      );
    })().catch((error) => {
      if (current)
        reportMobileActionFailure(error, {
          operation: "settings.ui_locale.apply",
          severity: "warning",
        });
    });
    return () => {
      current = false;
    };
  }, [localePreference, preferredLanguages, preferredLanguagesKey]);

  return <ThemedRootContent />;
}

export default function RootLayout() {
  const [i18nRuntime, setI18nRuntime] = useState<I18nRuntime | null>(null);
  const [directionRestartFailed, setDirectionRestartFailed] = useState(false);
  const onRecoveryLayout = useMemo(
    () =>
      createReadyShellSplashHandoff(
        () => SplashScreen.hideAsync(),
        (error) =>
          reportMobileActionFailure(error, {
            operation: "app.splash_screen.hide",
            severity: "warning",
          }),
      ),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void mobileI18nBootstrap
      .then(({ runtime }) => {
        markStartupPhase("i18n-ready");
        if (!cancelled) setI18nRuntime(runtime);
      })
      .catch((error) => {
        reportMobileActionFailure(error, {
          operation: "app.i18n.initialize",
        });
        if (!cancelled && error instanceof MobileLayoutDirectionRestartError) {
          // Catalog bootstrap succeeded. Present a localized, explicit recovery
          // instead of hiding the failed native direction behind the splash.
          setI18nRuntime(getMobileI18nRuntime());
          setDirectionRestartFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!i18nRuntime) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <I18nProvider runtime={i18nRuntime}>
        <QueryClientProvider client={queryClient}>
          {/* Expo Router already provides the window safe area. A second JSX
              provider broadcasts every inset change as NativeWind variables
              to every retained screen. Insets here are consumed natively. */}
          {directionRestartFailed ? (
            <MobileAppThemeScope
              preference={useSettingsStore.getState().theme}
              style={{ flex: 1 }}
            >
              <MobileLayoutDirectionRecovery onLayout={onRecoveryLayout} />
            </MobileAppThemeScope>
          ) : (
            <MobileWindowInsetProvider>
              <LocaleSynchronizedApp />
            </MobileWindowInsetProvider>
          )}
        </QueryClientProvider>
      </I18nProvider>
    </GestureHandlerRootView>
  );
}
