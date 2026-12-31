import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  useLocation,
  useParams,
} from "react-router-dom";
import { lazy, Suspense, useEffect, useMemo, type ReactNode } from "react";
import { useSemanticBackgroundActivitySources } from "@noquitlingo/shared/current-activity";
import { GlobalProvider } from "./context/GlobalContext";
import { NanoPreparationHost } from "./services/NanoPreparationHost";
import { BookFinaleProvider } from "./components/reading/BookFinaleProvider";
import { LibraryHubShell } from "./components/library/LibraryHubShell";
import { FeatureRoute } from "./components/FeatureRoute";
import { SavedDeviceComic } from "./views/comic/SavedDeviceComic";
import { useFeatureEnabled } from "./hooks/useFeatureEnabled";
import { resetDeviceComicBatch } from "./views/comic/deviceComicBatch";
import { resetWebComicOcrRuntime } from "./api/comic";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { AnalyticsRuntimeHost } from "./telemetry/AnalyticsRuntimeHost";
import { AnalyticsInvitationHost } from "./telemetry/AnalyticsInvitationHost";
import {
  DesktopRuntimeProvider,
  useDesktopRuntime,
} from "./context/DesktopRuntimeContext";
import ProtectedRoute from "./components/ProtectedRoute";
import {
  getLoginReturnPath,
  isAddAccountLoginMode,
} from "./views/auth/loginRouteMode";
import DesktopFirstRun from "./components/desktop/DesktopFirstRun";
import { DesktopUpdateProvider } from "./components/desktop/DesktopUpdateProvider";
import { DesktopSessionRecoveryNotice } from "./components/desktop/DesktopSessionRecoveryNotice";
import { useDesktopSessionRecovery } from "./hooks/useDesktopSessionRecovery";
import { AuthenticatedWebContentUploadProvider } from "./features/content-upload/ContentUploadExperience";

// Auth Pages
const LoginPage = lazy(() =>
  import("./views/auth").then((mod) => ({ default: mod.LoginPage })),
);
const RegisterPage = lazy(() =>
  import("./views/auth").then((mod) => ({ default: mod.RegisterPage })),
);

// Main Pages
// This lightweight route owns its own loading boundary, so loading chart
// modules cannot replace the entire app (including its titlebar) with a spinner.
import PerformanceReport from "./views/PerformanceReport";
const VoiceLab = lazy(() => import("./views/VoiceLab"));
const AssistantLab = import.meta.env.DEV
  ? lazy(() => import("./features/assistant/AssistantLabPage"))
  : null;
const LiveAssistantHost = lazy(
  () => import("./features/assistant/LiveAssistantHost"),
);
const AUIStreamingDemo = lazy(() => import("./views/AUIStreamingDemo"));
const ReadingMode = lazy(() => import("./views/ReadingMode"));
const NavDashboard = lazy(() => import("./views/NavDashboard"));
const BookLibraryView = lazy(() => import("./views/SourceLibraryView"));
const PdfReaderView = lazy(() => import("./views/pdf/PdfReaderView"));
const MobilePdfReaderView = lazy(
  () => import("./views/pdf/MobilePdfReaderView"),
);
const PracticeView = lazy(() => import("./views/practice/PracticeView"));
const SentenceStudy = lazy(() => import("./components/sentence-study"));
const ReviewHub = lazy(() => import("./views/ReviewHub"));
const DebugIndexView = lazy(() => import("./views/debug/DebugIndexView"));
const AnalyticsTrackerDebugView = lazy(
  () => import("./views/debug/AnalyticsTrackerDebugView"),
);
const VoxtralRealtimeDebugView = lazy(
  () => import("./views/debug/VoxtralRealtimeDebugView"),
);
const SettingsPage = lazy(() => import("./views/SettingsPage"));
const AboutSettingsPage = lazy(
  () => import("./views/settings/AboutSettingsPage"),
);
const WhatsNewSettingsPage = lazy(
  () => import("./views/settings/WhatsNewSettingsPage"),
);
const OpenSourceLicensesPage = lazy(
  () => import("./views/settings/OpenSourceLicensesPage"),
);
const DeviceDictionarySettingsPage = lazy(
  () => import("./views/settings/DeviceDictionarySettingsPage"),
);

// Podcast
import { AiConsentProvider } from "./components/AiConsentProvider";
import { PodcastProvider } from "./context/PodcastContext";
import { AudiobookPlaybackProvider } from "./context/AudiobookPlaybackContext";

import PlayerBar from "./components/podcast/PlayerBar";
import AudiobookPlayerBar from "./components/audiobook/AudiobookPlayerBar";
import { WebAudiobookActivityBridge } from "./currentActivity/WebAudiobookActivityBridge";
import { buildRouteActivityContribution } from "./currentActivity/buildRouteActivityContribution";
import { resolveProductActivityJourney } from "./currentActivity/productActivityJourney";
import { resolveDesktopRuntimeActivity } from "./currentActivity/desktopRuntimeActivity";
import { useDetailedActivitySource } from "./currentActivity/useDetailedActivitySource";
import { useActivitySource } from "./utils/currentActivity";
const PodcastLibraryView = lazy(
  () => import("./views/podcast/PodcastLibraryView"),
);
const PodcastSearchView = lazy(
  () => import("./views/podcast/PodcastSearchView"),
);
const PodcastFeedDetailView = lazy(
  () => import("./views/podcast/PodcastFeedDetailView"),
);
const PodcastEpisodeReviewView = lazy(
  () => import("./views/podcast/PodcastEpisodeReviewView"),
);
const PodcastClipReviewView = lazy(
  () => import("./views/podcast/PodcastClipReviewView"),
);
const PodcastDownloadsView = lazy(
  () => import("./views/podcast/PodcastDownloadsView"),
);
const PodcastFavoritesView = lazy(
  () => import("./views/podcast/PodcastFavoritesView"),
);
const PodcastPlaylistsView = lazy(
  () => import("./views/podcast/PodcastPlaylistsView"),
);
const PodcastPlaylistDetailView = lazy(
  () => import("./views/podcast/PodcastPlaylistDetailView"),
);

// Audiobook
const AudiobookLibraryView = lazy(() =>
  import("./views/audiobook").then((mod) => ({
    default: mod.AudiobookLibraryView,
  })),
);
function AudiobookBookRedirect() {
  const { bookId } = useParams();
  const { search } = useLocation();
  const origin = new URLSearchParams(search).get("origin") ?? "remote";
  const params = new URLSearchParams({ resume: bookId ?? "", origin });
  return <Navigate to={`/audiobook?${params}`} replace />;
}

// Visual Reading
const ComicLibraryView = lazy(() =>
  import("./views/comic").then((mod) => ({
    default: mod.ComicLibraryView,
  })),
);
const ComicReaderView = lazy(() =>
  import("./views/comic").then((mod) => ({
    default: mod.ComicReaderView,
  })),
);

// Unified Player
const UnifiedPlayerView = lazy(
  () => import("./views/player/UnifiedPlayerView"),
);

const isAuiEnabled = import.meta.env.VITE_AUI_ENABLED === "true";

/**
 * Public Route - Redirects to nav if already authenticated
 */
function PublicRoute({ children }: { children: ReactNode }) {
  const { isAuthenticated, hasRetainedLocalAccess, loading } = useAuth() as {
    isAuthenticated: boolean;
    hasRetainedLocalAccess: boolean;
    loading: boolean;
  };
  const location = useLocation();
  const { target: recovery } = useDesktopSessionRecovery();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface-canvas">
        <div className="w-12 h-12 border-4 border-action-primary-bg/30 border-t-action-primary-bg rounded-full animate-spin" />
      </div>
    );
  }

  if (location.state?.desktopRecoveryEpisode !== undefined && !recovery) {
    return (
      <Navigate
        to={
          isAuthenticated || hasRetainedLocalAccess
            ? getLoginReturnPath(location.state?.returnTo)
            : "/login"
        }
        replace
      />
    );
  }
  if (
    (isAuthenticated || hasRetainedLocalAccess) &&
    !isAddAccountLoginMode(location.search) &&
    !recovery
  ) {
    return (
      <Navigate to={getLoginReturnPath(location.state?.returnTo)} replace />
    );
  }

  return children;
}

function BooksLibraryRoute() {
  return (
    <LibraryHubShell activeCategory="books">
      <Suspense fallback={null}>
        <BookLibraryView />
      </Suspense>
    </LibraryHubShell>
  );
}

function AppRoutes() {
  const comicsEnabled = useFeatureEnabled("comics", "comic-ocr-runtime");
  useEffect(() => {
    if (!comicsEnabled) {
      resetWebComicOcrRuntime();
      resetDeviceComicBatch();
    }
  }, [comicsEnabled]);
  const { pathname } = useLocation();
  const isDev = import.meta.env.DEV;

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [pathname]);

  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-surface-canvas">
          <div className="w-12 h-12 border-4 border-action-primary-bg/30 border-t-action-primary-bg rounded-full animate-spin" />
        </div>
      }
    >
      <Routes>
        {/* Auth routes (public only) */}
        <Route
          path="/login"
          element={
            <PublicRoute>
              <LoginPage />
            </PublicRoute>
          }
        />
        <Route
          path="/register"
          element={
            <PublicRoute>
              <RegisterPage />
            </PublicRoute>
          }
        />

        {/* Protected routes */}
        <Route
          path="/nav"
          element={
            <ProtectedRoute>
              <NavDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/library"
          element={
            <ProtectedRoute>
              <BooksLibraryRoute />
            </ProtectedRoute>
          }
        />
        <Route
          path="/reading"
          element={
            <ProtectedRoute>
              <ReadingMode />
            </ProtectedRoute>
          }
        />
        <Route
          path="/pdf/:itemId"
          element={
            <ProtectedRoute>
              <PdfReaderView />
            </ProtectedRoute>
          }
        />
        <Route
          path="/mobile-pdf/:itemId"
          element={
            <ProtectedRoute>
              <MobilePdfReaderView />
            </ProtectedRoute>
          }
        />
        <Route
          path="/sentence-study"
          element={
            <ProtectedRoute>
              <SentenceStudy />
            </ProtectedRoute>
          }
        />
        <Route
          path="/performance"
          element={
            <ProtectedRoute>
              <PerformanceReport />
            </ProtectedRoute>
          }
        />
        <Route
          path="/performance/time"
          element={<Navigate to="/performance" replace />}
        />
        {isAuiEnabled ? (
          <Route
            path="/aui-stream-demo"
            element={
              <ProtectedRoute>
                <AUIStreamingDemo />
              </ProtectedRoute>
            }
          />
        ) : null}
        <Route
          path="/review"
          element={
            <ProtectedRoute>
              <ReviewHub />
            </ProtectedRoute>
          }
        />
        <Route
          path="/debug"
          element={
            isDev ? (
              <ProtectedRoute>
                <DebugIndexView />
              </ProtectedRoute>
            ) : (
              <Navigate to="/nav" replace />
            )
          }
        />
        <Route
          path="/debug/analytics-tracker"
          element={
            isDev ? (
              <ProtectedRoute>
                <AnalyticsTrackerDebugView />
              </ProtectedRoute>
            ) : (
              <Navigate to="/nav" replace />
            )
          }
        />
        <Route
          path="/debug/voxtral-realtime"
          element={
            isDev ? (
              <ProtectedRoute>
                <VoxtralRealtimeDebugView />
              </ProtectedRoute>
            ) : (
              <Navigate to="/nav" replace />
            )
          }
        />
        <Route
          path="/debug/assistant-lab"
          element={
            AssistantLab ? (
              <ProtectedRoute>
                <AssistantLab />
              </ProtectedRoute>
            ) : (
              <Navigate to="/nav" replace />
            )
          }
        />
        <Route
          path="/debug/voice-lab"
          element={
            isDev ? (
              <ProtectedRoute>
                <VoiceLab />
              </ProtectedRoute>
            ) : (
              <Navigate to="/nav" replace />
            )
          }
        />
        <Route
          path="/debug/practice"
          element={
            isDev ? (
              <ProtectedRoute>
                <PracticeView />
              </ProtectedRoute>
            ) : (
              <Navigate to="/nav" replace />
            )
          }
        />
        <Route
          path="/settings/about"
          element={
            <ProtectedRoute>
              <AboutSettingsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/settings/whats-new"
          element={
            <ProtectedRoute>
              <WhatsNewSettingsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/settings/open-source-licenses"
          element={
            <ProtectedRoute>
              <OpenSourceLicensesPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/settings/device-dictionaries"
          element={<DeviceDictionarySettingsPage />}
        />
        <Route
          path="/settings"
          element={
            <ProtectedRoute>
              <SettingsPage />
            </ProtectedRoute>
          }
        />

        <Route
          path="/podcast"
          element={
            <ProtectedRoute>
              <PodcastLibraryView />
            </ProtectedRoute>
          }
        />
        <Route
          path="/podcast/search"
          element={
            <ProtectedRoute>
              <PodcastSearchView />
            </ProtectedRoute>
          }
        />
        <Route
          path="/podcast/feed/:feedId"
          element={
            <ProtectedRoute>
              <PodcastFeedDetailView />
            </ProtectedRoute>
          }
        />
        <Route
          path="/review/podcast-clips"
          element={
            <ProtectedRoute>
              <PodcastClipReviewView />
            </ProtectedRoute>
          }
        />
        <Route
          path="/review/podcast/:itemId"
          element={
            <ProtectedRoute>
              <PodcastEpisodeReviewView />
            </ProtectedRoute>
          }
        />
        <Route
          path="/podcast/downloads"
          element={
            <ProtectedRoute>
              <PodcastDownloadsView />
            </ProtectedRoute>
          }
        />
        <Route
          path="/podcast/favorites"
          element={
            <ProtectedRoute>
              <PodcastFavoritesView />
            </ProtectedRoute>
          }
        />
        <Route
          path="/podcast/playlists"
          element={
            <ProtectedRoute>
              <PodcastPlaylistsView />
            </ProtectedRoute>
          }
        />
        <Route
          path="/podcast/playlist/:playlistId"
          element={
            <ProtectedRoute>
              <PodcastPlaylistDetailView />
            </ProtectedRoute>
          }
        />

        {/* Audiobook routes */}
        <Route
          path="/audiobook"
          element={
            <ProtectedRoute>
              <AudiobookLibraryView />
            </ProtectedRoute>
          }
        />
        <Route
          path="/audiobook/:bookId"
          element={
            <ProtectedRoute>
              <AudiobookBookRedirect />
            </ProtectedRoute>
          }
        />

        {/* Visual Reading routes */}
        <Route
          path="/comic"
          element={
            <ProtectedRoute>
              <FeatureRoute feature="comics">
                <ComicLibraryView />
              </FeatureRoute>
            </ProtectedRoute>
          }
        />
        <Route
          path="/comic/:itemId"
          element={
            <ProtectedRoute>
              <FeatureRoute
                feature="comics"
                fallback={
                  window.noQuitLingoDesktop?.comicOcr ? (
                    <SavedDeviceComic
                      fallback={<Navigate to="/library" replace />}
                    >
                      {({ revision }) => (
                        <ComicReaderView savedRevision={revision} />
                      )}
                    </SavedDeviceComic>
                  ) : undefined
                }
              >
                <ComicReaderView />
              </FeatureRoute>
            </ProtectedRoute>
          }
        />

        {/* Unified Player route (Podcast intensive listening + Audiobook) */}
        <Route
          path="/player/:sourceType/:contentId"
          element={
            <ProtectedRoute>
              <UnifiedPlayerView />
            </ProtectedRoute>
          }
        />

        {/* Redirects */}
        <Route path="/" element={<Navigate to="/nav" replace />} />
        <Route
          path="/profile-stats"
          element={<Navigate to="/performance" replace />}
        />
        <Route path="*" element={<Navigate to="/nav" replace />} />
      </Routes>
    </Suspense>
  );
}

function RouteActivityBridge() {
  const location = useLocation();
  const contribution = useMemo(
    () =>
      buildRouteActivityContribution({
        pathname: location.pathname,
        search: location.search,
      }),
    [location.pathname, location.search],
  );
  const signature = useMemo(
    () => `${location.pathname}:${location.search}`,
    [location.pathname, location.search],
  );

  useActivitySource("web:route", {
    contribution,
    role: "ambient",
    attention: "visible",
    signature,
  });

  return null;
}

function ProductActivityJourneyBridge() {
  const location = useLocation();
  const journey = useMemo(
    () => resolveProductActivityJourney(location.pathname, location.search),
    [location.pathname, location.search],
  );

  useActivitySource(
    "web:product-journey",
    journey
      ? {
          contribution: journey.contribution,
          // A journey source is the fallback for routes without a domain
          // producer. When a detailed producer is expected it remains visible
          // for coverage checks, but must never displace that producer.
          role: journey.definition.detailSourceId ? "ambient" : "primary",
          attention: "visible",
          signature: journey.signature,
        }
      : null,
  );

  return null;
}

function RuntimeLoadingState() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-surface-canvas">
      <div className="w-12 h-12 border-4 border-action-primary-bg/30 border-t-action-primary-bg rounded-full animate-spin" />
    </div>
  );
}

function DesktopRuntimeGate({ children }: { children: ReactNode }) {
  const desktopRuntime = useDesktopRuntime();
  const runtimeContext = useMemo(
    () =>
      resolveDesktopRuntimeActivity({
        isDesktop: desktopRuntime.isDesktop,
        loading: desktopRuntime.loading,
        runtimeMode: desktopRuntime.desktopRuntimeMode,
        cloudChoiceAvailable: desktopRuntime.cloudChoiceAvailable,
      }),
    [
      desktopRuntime.cloudChoiceAvailable,
      desktopRuntime.desktopRuntimeMode,
      desktopRuntime.isDesktop,
      desktopRuntime.loading,
    ],
  );
  useDetailedActivitySource(runtimeContext);

  if (desktopRuntime.loading) {
    return <RuntimeLoadingState />;
  }

  if (
    desktopRuntime.isDesktop &&
    desktopRuntime.desktopRuntimeMode === "unset"
  ) {
    return <DesktopFirstRun />;
  }

  return children;
}

function RuntimeScopedApp() {
  const desktopRuntime = useDesktopRuntime();
  useSemanticBackgroundActivitySources(
    desktopRuntime.isDesktop ? "desktop" : "web",
    "web",
  );
  const routeContent = (
    <>
      <NanoPreparationHost />
      <RouteActivityBridge />
      <ProductActivityJourneyBridge />
      {desktopRuntime.isDesktop && <DesktopSessionRecoveryNotice />}
      <AppRoutes />
      <Suspense fallback={null}>
        <LiveAssistantHost />
      </Suspense>
    </>
  );

  if (
    desktopRuntime.isDesktop &&
    desktopRuntime.desktopRuntimeMode === "local-only"
  ) {
    return (
      <GlobalProvider>
        <AuthenticatedWebContentUploadProvider>
          <AiConsentProvider>
            <PodcastProvider>
              <AudiobookPlaybackProvider>
                <WebAudiobookActivityBridge />
                {routeContent}
                <PlayerBar />
                <AudiobookPlayerBar />
              </AudiobookPlaybackProvider>
            </PodcastProvider>
          </AiConsentProvider>
        </AuthenticatedWebContentUploadProvider>
      </GlobalProvider>
    );
  }

  return (
    <GlobalProvider>
      <AuthenticatedWebContentUploadProvider>
        <AiConsentProvider>
          <PodcastProvider>
            <AudiobookPlaybackProvider>
              <WebAudiobookActivityBridge />
              {routeContent}
              <PlayerBar />
              <AudiobookPlayerBar />
            </AudiobookPlaybackProvider>
          </PodcastProvider>
        </AiConsentProvider>
      </AuthenticatedWebContentUploadProvider>
    </GlobalProvider>
  );
}

function App() {
  return (
    <DesktopRuntimeProvider>
      <AuthProvider>
        <BrowserRouter>
          <DesktopUpdateProvider>
            <DesktopRuntimeGate>
              <AnalyticsRuntimeHost />
              <AnalyticsInvitationHost />
              <BookFinaleProvider>
                <RuntimeScopedApp />
              </BookFinaleProvider>
            </DesktopRuntimeGate>
          </DesktopUpdateProvider>
        </BrowserRouter>
      </AuthProvider>
    </DesktopRuntimeProvider>
  );
}

export default App;
