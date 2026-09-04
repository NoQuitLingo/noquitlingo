import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@lumoralingo/i18n/react";
import "@lumoralingo/ui-tokens/generated/css";
import "./index.css";
import App from "./App";
import { initLogBridge } from "./utils/logBridge";
import { ToastProvider } from "./components/ui";
import LogErrorBoundary from "./components/LogErrorBoundary";
import { initializeRenderers } from "./components/content";
import { initAnalyticsTracker } from "./utils/analyticsTracker";
import {
  initializeAuthBaseUrlFromStorage,
  initializeMobilePdfAuthFromStorage,
} from "./api/auth";
import { installCurrentActivityProbeForE2E } from "./test/installCurrentActivityProbe";
import { initializeDesktopActivityPublisher } from "./currentActivity/desktopActivityPublisher";
import { initializeWebThemeFromStorage } from "./theme";
import { initializeWebI18n } from "./i18n/webI18n";

async function bootstrapWebApp() {
  // Desktop keeps a main-process mirror so recovery and first paint agree even
  // when renderer storage has not been hydrated yet.
  let desktopLocalePreference: unknown;
  try {
    const desktopSettings = await window.lumoraDesktop?.getSettingsSnapshot?.();
    desktopLocalePreference = desktopSettings?.uiLocalePreference;
  } catch {
    desktopLocalePreference = undefined;
  }

  // Locale is resolved before any React UI paints, including error boundaries.
  const { runtime: i18nRuntime } = await initializeWebI18n({
    preference: desktopLocalePreference,
  });

  if (import.meta.env.DEV) {
    initLogBridge();
  }

  // Apply the persisted theme before React paints. Desktop uses the same renderer.
  initializeWebThemeFromStorage();

  initializeRenderers();

  const isMobilePdfRoute =
    typeof window !== "undefined" &&
    window.location.pathname.startsWith("/mobile-pdf/");

  if (isMobilePdfRoute) {
    initializeMobilePdfAuthFromStorage();
  } else {
    initializeAuthBaseUrlFromStorage();
  }

  initAnalyticsTracker();
  installCurrentActivityProbeForE2E();
  initializeDesktopActivityPublisher();

  const rootElement = document.getElementById("root");
  if (!rootElement) {
    throw new Error("Root element '#root' not found");
  }

  createRoot(rootElement).render(
    <StrictMode>
      <I18nProvider runtime={i18nRuntime}>
        <LogErrorBoundary>
          <ToastProvider>
            <App />
          </ToastProvider>
        </LogErrorBoundary>
      </I18nProvider>
    </StrictMode>,
  );
}

void bootstrapWebApp();
