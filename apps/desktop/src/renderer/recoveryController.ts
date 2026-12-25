import type { I18nRuntime, MessageKey } from "@noquitlingo/i18n";
import type { DesktopLocalRecoveryResult } from "../shared/ipc";

interface RecoveryDesktopApi {
  retryLoad?: () => void;
  exportDiagnosticsBundle?: () => Promise<string | null>;
  openLogDir?: () => Promise<string>;
  restoreLocalRecoveryArchive?: () => Promise<DesktopLocalRecoveryResult>;
}

interface RecoveryWindow {
  location: Pick<Location, "reload">;
  noQuitLingoDesktop?: RecoveryDesktopApi;
  close: () => void;
}

export interface RecoveryControllerOptions {
  runtime: I18nRuntime;
  documentRef: Document;
  windowRef: RecoveryWindow;
  title?: string | null;
  message?: string | null;
  canRestoreLocalData?: boolean;
}

export function initializeRecoveryController({
  runtime,
  documentRef,
  windowRef,
  title,
  message,
  canRestoreLocalData = false,
}: RecoveryControllerOptions): void {
  const byId = <T extends HTMLElement>(id: string): T => {
    const element = documentRef.getElementById(id);
    if (!element) throw new Error(`Missing startup recovery element: ${id}`);
    return element as T;
  };
  const t = (id: MessageKey) => runtime.t(id);
  const desktopApi = windowRef.noQuitLingoDesktop || {};
  const retryButton = byId<HTMLButtonElement>("retry");
  const exportButton = byId<HTMLButtonElement>("exportDiagnostics");
  const openLogsButton = byId<HTMLButtonElement>("openLogs");
  const restoreButton = byId<HTMLButtonElement>("restoreLocalData");
  const status = byId<HTMLElement>("status");

  documentRef.documentElement.lang = runtime.locale;
  documentRef.documentElement.dir = runtime.direction;
  documentRef.title = t("desktop:recovery.documentTitle");
  byId("eyebrow").textContent = t("desktop:recovery.eyebrow");
  byId("title").textContent = title || t("desktop:recovery.defaultTitle");
  byId("message").textContent = message || t("desktop:recovery.defaultMessage");
  byId("data-safe").textContent = t("desktop:recovery.dataSafeStrong");
  byId("guidance").textContent = t("desktop:recovery.guidance");
  byId("actions").setAttribute(
    "aria-label",
    t("desktop:recovery.actionsLabel"),
  );
  retryButton.textContent = t("desktop:recovery.retry");
  exportButton.textContent = t("desktop:recovery.export");
  openLogsButton.textContent = t("desktop:recovery.openLogs");
  restoreButton.textContent = t("desktop:localRecovery.restore");
  restoreButton.hidden =
    !canRestoreLocalData || !desktopApi.restoreLocalRecoveryArchive;
  byId("close").textContent = t("desktop:recovery.close");
  byId("privacy").textContent = t("desktop:recovery.privacy");

  const setStatus = (text: string, tone = "info") => {
    status.textContent = text;
    status.dataset.tone = tone;
    status.hidden = false;
  };

  retryButton.addEventListener("click", () => {
    retryButton.disabled = true;
    retryButton.textContent = t("desktop:recovery.retrying");
    setStatus(t("desktop:recovery.status.retrying"));

    try {
      if (desktopApi.retryLoad) {
        desktopApi.retryLoad();
      } else {
        windowRef.location.reload();
      }
    } catch {
      retryButton.disabled = false;
      retryButton.textContent = t("desktop:recovery.retry");
      setStatus(t("desktop:recovery.status.retryFailed"), "warning");
    }
  });

  exportButton.addEventListener("click", async () => {
    if (!desktopApi.exportDiagnosticsBundle) {
      setStatus(t("desktop:recovery.status.diagnosticsUnavailable"), "warning");
      return;
    }

    exportButton.disabled = true;
    exportButton.textContent = t("desktop:recovery.exporting");
    try {
      const exportedPath = await desktopApi.exportDiagnosticsBundle();
      setStatus(
        exportedPath
          ? t("desktop:recovery.status.diagnosticsSaved")
          : t("desktop:recovery.status.diagnosticsCancelled"),
        exportedPath ? "info" : "warning",
      );
    } catch {
      setStatus(t("desktop:recovery.status.diagnosticsFailed"), "warning");
    } finally {
      exportButton.disabled = false;
      exportButton.textContent = t("desktop:recovery.export");
    }
  });

  openLogsButton.addEventListener("click", async () => {
    if (!desktopApi.openLogDir) {
      setStatus(t("desktop:recovery.status.logsUnavailable"), "warning");
      return;
    }

    openLogsButton.disabled = true;
    try {
      const result = await desktopApi.openLogDir();
      setStatus(
        result
          ? t("desktop:recovery.status.logsFailed")
          : t("desktop:recovery.status.logsOpened"),
        result ? "warning" : "info",
      );
    } catch {
      setStatus(t("desktop:recovery.status.logsFailed"), "warning");
    } finally {
      openLogsButton.disabled = false;
    }
  });

  byId("close").addEventListener("click", () => windowRef.close());
  restoreButton.addEventListener("click", async () => {
    if (!canRestoreLocalData || !desktopApi.restoreLocalRecoveryArchive) return;
    restoreButton.disabled = true;
    retryButton.disabled = true;
    setStatus(t("desktop:localRecovery.working"));
    try {
      const result = await desktopApi.restoreLocalRecoveryArchive();
      if (result.status === "failed")
        setStatus(t("desktop:localRecovery.failed"), "warning");
      else if (result.status === "cancelled") status.hidden = true;
    } catch {
      setStatus(t("desktop:localRecovery.failed"), "warning");
    } finally {
      restoreButton.disabled = false;
      retryButton.disabled = false;
    }
  });
  documentRef.documentElement.dataset.i18nReady = "true";
  retryButton.focus();
}
