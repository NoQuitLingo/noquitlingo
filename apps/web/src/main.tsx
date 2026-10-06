import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { getWebClientReadQueryClient } from "./lib/webClientCache";
import { I18nProvider } from "@lumoralingo/i18n/react";
import "@lumoralingo/ui-tokens/generated/css";
import "./index.css";
import { initLogBridge } from "./utils/logBridge";
import { ToastProvider } from "./components/ui/Toast";
import LogErrorBoundary from "./components/LogErrorBoundary";
import { initializeAuthBaseUrlFromStorage } from "./api/auth";
import { initializeNativePdfRuntime } from "./lib/nativePdfRuntime";
import { waitForNativePdfBootstrap } from "./lib/nativePdfSession";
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

  // Apply storage first so an admitted native host can override the theme.
  initializeWebThemeFromStorage();
  if (!(await waitForNativePdfBootstrap())) return;
  const nativePdfMode = initializeNativePdfRuntime();

  // Native modules need the scoped host binding, but not a ready translator.
  // Overlap their download with catalogs; no UI (including boundaries) paints
  // until both are ready. Browser app imports still wait for locale and auth.
  const [{ runtime: i18nRuntime }, nativeApp] = await Promise.all([
    initializeWebI18n({ preference: desktopLocalePreference }),
    nativePdfMode === "browser"
      ? undefined
      : import("./views/pdf/NativePdfReaderApp"),
  ]);

  if (import.meta.env.DEV) {
    initLogBridge();
  }

  if (nativePdfMode === "browser") {
    // Bind auth before importing app modules, not merely before rendering them.
    initializeAuthBaseUrlFromStorage();
  }
  const { default: App } =
    nativeApp ??
    (
      await Promise.all([
        import("./App"),
        import("./lib/browserRuntime").then(({ initializeBrowserRuntime }) =>
          initializeBrowserRuntime(),
        ),
      ])
    )[0];

  const rootElement = document.getElementById("root");
  if (!rootElement) {
    throw new Error("Root element '#root' not found");
  }

  createRoot(rootElement).render(
    <StrictMode>
      <I18nProvider runtime={i18nRuntime}>
        <LogErrorBoundary>
          <QueryClientProvider client={getWebClientReadQueryClient()}>
            <ToastProvider>
              <App />
            </ToastProvider>
          </QueryClientProvider>
        </LogErrorBoundary>
      </I18nProvider>
    </StrictMode>,
  );
}

void bootstrapWebApp();
