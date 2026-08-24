import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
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
import { installLearningContextProbeForE2E } from "./test/installLearningContextProbe";
import { initializeDesktopContextPublisher } from "./learningContext/desktopContextPublisher";

// Initialize logging bridge for development
if (import.meta.env.DEV) {
  initLogBridge();
}

// Initialize content renderers
initializeRenderers();

const isMobilePdfRoute =
  typeof window !== "undefined" &&
  window.location.pathname.startsWith("/mobile-pdf/");

// Initialize auth API target from persisted settings
if (isMobilePdfRoute) {
  initializeMobilePdfAuthFromStorage();
} else {
  initializeAuthBaseUrlFromStorage();
}

// Initialize analytics tracker
initAnalyticsTracker();

installLearningContextProbeForE2E();
initializeDesktopContextPublisher();

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Root element '#root' not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <LogErrorBoundary>
      <ToastProvider>
        <App />
      </ToastProvider>
    </LogErrorBoundary>
  </StrictMode>,
);
