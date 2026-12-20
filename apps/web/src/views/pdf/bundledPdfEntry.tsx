import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@lumoralingo/i18n/react";
import { initializeWebI18n } from "../../i18n/webI18n";
import { getWebClientReadQueryClient } from "../../lib/webClientCache";
import { initializeNativePdfRuntime } from "../../lib/nativePdfRuntime";
import {
  getNativePdfSession,
  isNativePdfSessionActive,
  waitForNativePdfBootstrap,
} from "../../lib/nativePdfSession";
import { ToastProvider } from "../../components/ui/Toast";
import { isWebsiteAuthBackend } from "../../utils/runtimeOrigin";
import { bundledPdfFetch } from "./bundledPdfFetch";
import { postPdfReaderMessage } from "./mobilePdfBridge";

/** Only reachable in the single-file app asset. No browser account, service
 * worker, hosted module, or anonymous fallback, even on missing admission. */
async function mount() {
  if (!(await waitForNativePdfBootstrap())) return;
  const locale = (
    window.__lumoraNativePdfBootstrap as { locale?: unknown } | undefined
  )?.locale;
  if (initializeNativePdfRuntime() !== "native") return;
  const session = getNativePdfSession();
  const root = document.getElementById("root");
  if (
    !session ||
    !root ||
    root.dataset.pdfHost !== session.id ||
    !isWebsiteAuthBackend(session.baseUrl)
  )
    return;

  window.fetch = bundledPdfFetch(
    session,
    isNativePdfSessionActive,
    window.fetch.bind(window),
  );
  const [{ default: App }, { runtime }] = await Promise.all([
    import("./NativePdfReaderApp"),
    initializeWebI18n({
      preference: locale,
      storage: null,
      includeManifest: false,
    }),
  ]);
  if (!isNativePdfSessionActive()) return;
  createRoot(root, { onUncaughtError: fail }).render(
    <I18nProvider runtime={runtime}>
      <QueryClientProvider client={getWebClientReadQueryClient()}>
        <ToastProvider>
          <App />
        </ToastProvider>
      </QueryClientProvider>
    </I18nProvider>,
  );
}

function fail() {
  const session = getNativePdfSession();
  if (session)
    postPdfReaderMessage({
      type: "PDF_ERROR",
      sourceId: session.sourceId,
      operation: "document",
      code: "unknown_error",
      fatal: true,
    });
}
void mount().catch(fail);
