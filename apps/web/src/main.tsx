import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@lumoralingo/i18n/react";
import "@lumoralingo/ui-tokens/generated/css";
import "./index.css";
import { initLogBridge } from "./utils/logBridge";
import { ToastProvider } from "./components/ui/Toast";
import LogErrorBoundary from "./components/LogErrorBoundary";
import { initializeAuthBaseUrlFromStorage } from "./api/auth";
import { initializeNativePdfRuntime } from "./lib/nativePdfRuntime";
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

  const nativePdfMode = initializeNativePdfRuntime();
  if (nativePdfMode === "browser") {
    // Bind auth before importing app modules, not merely before rendering them.
    initializeAuthBaseUrlFromStorage();
  }
  const [{ default: App }] =
    nativePdfMode === "browser"
      ? await Promise.all([
          import("./App"),
          import("./lib/browserRuntime").then(({ initializeBrowserRuntime }) =>
            initializeBrowserRuntime(),
          ),
        ])
      : [await import("./views/pdf/NativePdfReaderApp")];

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
