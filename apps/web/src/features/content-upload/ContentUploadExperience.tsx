/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  FileText,
  FileUp,
  RotateCcw,
  UploadCloud,
  X,
} from "lucide-react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  ContentUploadQueue,
  getActionFailureFeedback,
  type ContentUploadQueueExecutor,
  type ContentUploadQueueItem,
  type ContentUploadQueueSnapshot,
} from "@lumoralingo/shared";

import {
  CONTENT_UPLOAD_ACCEPT,
  isSupportedContentUploadFilename,
  notifyContentUploadBatchCompleted,
  uploadLearningContentFileAndWait,
} from "../../api/contentUploads";
import { getAuthSessionScope, subscribeAuthSessionScope } from "../../api/auth";
import { useAuth } from "../../context/AuthContext";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";

type AddFilesResult = {
  accepted: number;
  rejected: number;
};

interface WebContentUploadContextValue {
  snapshot: ContentUploadQueueSnapshot;
  addFiles: (files: readonly File[]) => AddFilesResult;
  openFilePicker: () => void;
  retry: (id: string) => boolean;
  retryAll: () => number;
  clearSettled: () => void;
}

interface WebContentUploadProviderProps {
  children: ReactNode;
  enabled: boolean;
  scopeKey: string | null;
  executor?: ContentUploadQueueExecutor<File>;
}

const WebContentUploadContext =
  createContext<WebContentUploadContextValue | null>(null);

function isFileDrag(event: DragEvent): boolean {
  return (
    (event.dataTransfer?.files.length ?? 0) > 0 ||
    Array.from(event.dataTransfer?.types ?? []).includes("Files")
  );
}

function getUploadErrorDescriptor(
  item: ContentUploadQueueItem,
): MessageDescriptor {
  if (item.failure) {
    return getActionFailureFeedback(item.failure, {
      titleDescriptor: describeMessage("sources:uploads.errors.title"),
      messageDescriptor: describeMessage(
        "sources:uploads.errors.defaultMessage",
      ),
    }).messageDescriptor;
  }

  const code = item.upload?.error?.code ?? "";
  if (code === "content_upload.protected_file") {
    return describeMessage("sources:uploads.errors.protectedFile");
  }
  if (
    code === "content_upload.unsupported_format" ||
    code === "content_upload.format_mismatch" ||
    code === "content_upload.unsafe_archive" ||
    code === "content_upload.empty" ||
    code.startsWith("content_upload.invalid_")
  ) {
    return describeMessage("sources:uploads.errors.invalidFile");
  }
  if (
    code === "content_upload.disabled" ||
    code === "content_upload.converter_unavailable"
  ) {
    return describeMessage("sources:uploads.errors.unavailable");
  }
  if (code === "content_upload.removed_by_admin") {
    return describeMessage("sources:uploads.errors.removed");
  }
  return describeMessage("sources:uploads.errors.defaultMessage");
}

function phaseLabel(
  phase: ContentUploadQueueItem["phase"],
  t: ReturnType<typeof useI18n>["t"],
): string {
  switch (phase) {
    case "waiting":
      return t("sources:uploads.status.waiting");
    case "uploading":
      return t("sources:uploads.status.uploading");
    case "queued":
      return t("sources:uploads.status.queued");
    case "validating":
      return t("sources:uploads.status.validating");
    case "indexing":
      return t("sources:uploads.status.indexing");
    case "ready":
      return t("sources:uploads.status.ready");
    case "failed":
      return t("sources:uploads.status.failed");
    case "removed":
      return t("sources:uploads.status.removed");
  }
}

function isSettledUploadPhase(phase: ContentUploadQueueItem["phase"]): boolean {
  return phase === "ready" || phase === "failed" || phase === "removed";
}

function UploadQueueRing({
  current,
  failed,
  finished,
  phase,
  ready,
  total,
}: {
  current: number;
  failed: boolean;
  finished: number;
  phase: ContentUploadQueueItem["phase"];
  ready: boolean;
  total: number;
}) {
  if (failed) {
    return (
      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-surface-raised text-text-primary">
        <AlertTriangle aria-hidden="true" className="h-5 w-5" />
      </span>
    );
  }
  if (ready) {
    return (
      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-surface-raised text-text-primary">
        <CheckCircle2 aria-hidden="true" className="h-5 w-5" />
      </span>
    );
  }

  const phaseFraction =
    phase === "waiting"
      ? 0.05
      : phase === "uploading"
        ? 0.2
        : phase === "queued"
          ? 0.35
          : phase === "validating"
            ? 0.6
            : phase === "indexing"
              ? 0.8
              : 0;
  const progress =
    total > 0 ? Math.min(100, ((finished + phaseFraction) / total) * 100) : 0;
  return (
    <span
      aria-hidden="true"
      className="relative flex h-12 w-12 shrink-0 items-center justify-center"
    >
      <svg className="h-12 w-12 -rotate-90" viewBox="0 0 36 36">
        <circle
          className="text-surface-raised"
          cx="18"
          cy="18"
          r="15"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
        />
        <circle
          className="text-action-primary-bg"
          cx="18"
          cy="18"
          r="15"
          fill="none"
          pathLength="100"
          stroke="currentColor"
          strokeDasharray="100"
          strokeDashoffset={100 - progress}
          strokeLinecap="round"
          strokeWidth="3"
        />
      </svg>
      <span className="absolute text-[9px] font-bold tabular-nums text-text-primary">
        {current}/{total}
      </span>
    </span>
  );
}

export function ContentUploadProgressPanel({
  clearSettled,
  openFilePicker,
  retry,
  snapshot,
}: {
  clearSettled: () => void;
  openFilePicker: () => void;
  retry: (id: string) => boolean;
  snapshot: ContentUploadQueueSnapshot;
}) {
  const { formatMessage, formatter, t } = useI18n();
  if (snapshot.totalCount === 0) return null;

  const activeItem =
    snapshot.items.find(
      (item) => !isSettledUploadPhase(item.phase) && item.phase !== "waiting",
    ) ?? snapshot.items.find((item) => !isSettledUploadPhase(item.phase));
  const failedItem = snapshot.items.find(
    (item) => item.phase === "failed" || item.phase === "removed",
  );
  const displayItem =
    activeItem ?? failedItem ?? snapshot.items[snapshot.items.length - 1];
  if (!displayItem) return null;

  const itemIndex = snapshot.items.findIndex(
    (item) => item.id === displayItem.id,
  );
  const current = Math.max(1, itemIndex + 1);
  const failed =
    displayItem.phase === "failed" || displayItem.phase === "removed";
  const ready = !snapshot.isActive && snapshot.failedCount === 0;
  const position = `${formatter.formatNumber(current)}/${formatter.formatNumber(
    snapshot.totalCount,
  )}`;
  const status = failed
    ? formatMessage(getUploadErrorDescriptor(displayItem))
    : ready
      ? t("sources:uploads.progress.completeTitle")
      : phaseLabel(displayItem.phase, t);
  const summary = t("sources:uploads.progress.summary", {
    finished: formatter.formatNumber(snapshot.finishedCount),
    total: formatter.formatNumber(snapshot.totalCount),
  });

  return (
    <aside
      aria-label={t("sources:uploads.progress.regionLabel")}
      aria-live="polite"
      role={failed ? "alert" : "status"}
      className="fixed bottom-[calc(0.5rem+env(safe-area-inset-bottom,0px)+var(--app-mobile-bottom-nav-height,0px)+var(--app-player-notice-clearance,0px))] end-4 z-[85] flex w-[min(27rem,calc(100vw-2rem))] items-center gap-3 rounded-2xl border border-border-default bg-surface-card/95 p-2 pe-3 shadow-soft backdrop-blur-xl sm:rounded-full lg:bottom-[calc(0.5rem+var(--app-player-notice-clearance,0px))]"
      data-testid="content-upload-progress"
    >
      <UploadQueueRing
        current={current}
        failed={failed}
        finished={snapshot.finishedCount}
        phase={displayItem.phase}
        ready={ready}
        total={snapshot.totalCount}
      />
      <div className="min-w-0 flex-1">
        <p
          className="truncate text-sm font-semibold text-text-primary"
          dir="auto"
          title={displayItem.name}
        >
          {displayItem.name}
        </p>
        <p className="mt-0.5 truncate text-xs text-text-muted" title={status}>
          {status}
          {!failed && snapshot.totalCount > 1 ? ` · ${position}` : null}
        </p>
        <span className="sr-only">{summary}</span>
      </div>
      {failed ? (
        <button
          type="button"
          onClick={() => {
            if (displayItem.retryable) retry(displayItem.id);
            else openFilePicker();
          }}
          className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border border-border-default bg-surface-card px-3 text-xs font-semibold text-text-primary transition-colors hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/60"
        >
          {displayItem.retryable ? (
            <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
          ) : (
            <UploadCloud aria-hidden="true" className="h-3.5 w-3.5" />
          )}
          {t(
            displayItem.retryable
              ? "sources:uploads.actions.retry"
              : "sources:uploads.actions.chooseAnother",
          )}
        </button>
      ) : null}
      {!snapshot.isActive ? (
        <button
          type="button"
          onClick={clearSettled}
          aria-label={t("sources:uploads.actions.dismiss")}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/60"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      ) : null}
    </aside>
  );
}

export function ContentUploadUnsupportedNotice({
  fileName,
  onChooseAnother,
  onDismiss,
  rejectedCount = 1,
  stacked = false,
}: {
  fileName: string;
  onChooseAnother: () => void;
  onDismiss: () => void;
  rejectedCount?: number;
  stacked?: boolean;
}) {
  const { t } = useI18n();
  const detail =
    rejectedCount > 1 ? t("sources:uploads.selection.unsupported") : fileName;

  return (
    <aside
      aria-label={t("sources:uploads.selection.unsupported")}
      data-testid="content-upload-unsupported"
      data-tone="neutral"
      role="alert"
      className={`fixed end-4 z-[86] flex w-[min(25rem,calc(100vw-2rem))] items-center gap-3 rounded-2xl border border-border-default bg-surface-card/95 p-2 ps-3 shadow-soft backdrop-blur-xl sm:rounded-full ${
        stacked
          ? "bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px)+var(--app-mobile-bottom-nav-height,0px)+var(--app-player-notice-clearance,0px))] lg:bottom-[calc(5.5rem+var(--app-player-notice-clearance,0px))]"
          : "bottom-[calc(0.5rem+env(safe-area-inset-bottom,0px)+var(--app-mobile-bottom-nav-height,0px)+var(--app-player-notice-clearance,0px))] lg:bottom-[calc(0.5rem+var(--app-player-notice-clearance,0px))]"
      }`}
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-raised text-text-primary">
        <FileText aria-hidden="true" className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-text-primary">
          {t("sources:uploads.actions.chooseAnother")}
        </p>
        <p className="mt-0.5 truncate text-xs text-text-muted" title={detail}>
          {detail}
        </p>
      </div>
      <button
        type="button"
        onClick={onChooseAnother}
        className="inline-flex min-h-9 shrink-0 items-center rounded-full border border-border-default bg-surface-card px-3 text-xs font-semibold text-text-primary transition-colors hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/60"
      >
        {t("sources:uploads.actions.chooseFiles")}
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t("sources:uploads.actions.dismiss")}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/60"
      >
        <X aria-hidden="true" className="h-4 w-4" />
      </button>
    </aside>
  );
}

export function WebContentUploadPickerButton({
  onClick,
}: {
  onClick: () => void;
}) {
  const { t } = useI18n();
  const label = t("sources:uploads.actions.chooseFiles");

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border-default bg-surface-card text-text-primary shadow-soft transition-colors hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/60 sm:h-10 sm:w-auto sm:gap-2 sm:px-4 sm:text-sm sm:font-semibold"
    >
      <FileUp aria-hidden="true" className="h-4 w-4" />
      <span className="hidden sm:block">{label}</span>
    </button>
  );
}

function UploadFormatGlyph({
  format,
}: {
  format: "EPUB" | "PDF" | "MOBI" | "AZW" | "AZW3";
}) {
  const Icon = format === "PDF" ? FileText : BookOpen;
  return (
    <span
      aria-label={format}
      role="img"
      className="relative flex h-11 w-11 items-center justify-center rounded-xl border border-border-default bg-surface-card text-text-secondary shadow-soft sm:h-12 sm:w-12"
    >
      <Icon aria-hidden="true" className="h-5 w-5" />
      <span
        aria-hidden="true"
        className="absolute -bottom-1 rounded border border-border-default bg-surface-card px-1 text-[7px] font-bold tracking-tight text-text-primary"
      >
        {format}
      </span>
    </span>
  );
}

export function ContentUploadDropOverlay() {
  const { t } = useI18n();

  return (
    <div
      className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center bg-surface-canvas/80 p-4 backdrop-blur-sm"
      data-testid="content-upload-drop-overlay"
      role="status"
      aria-live="assertive"
    >
      <section className="text-center">
        <div className="relative mx-auto h-64 w-64 sm:h-72 sm:w-72">
          <span className="absolute inset-0 rounded-full border border-dashed border-action-primary-bg/40" />
          <span className="absolute inset-8 rounded-full border border-border-default bg-surface-card/50 sm:inset-10" />
          <span className="absolute inset-16 flex items-center justify-center rounded-full bg-action-primary-bg text-text-inverse shadow-soft sm:inset-20">
            <UploadCloud aria-hidden="true" className="h-9 w-9" />
          </span>
          <span className="absolute start-1/2 top-0 -translate-x-1/2">
            <UploadFormatGlyph format="EPUB" />
          </span>
          <span className="absolute end-1 top-[30%] -translate-y-1/2">
            <UploadFormatGlyph format="PDF" />
          </span>
          <span className="absolute bottom-[3%] end-[13%]">
            <UploadFormatGlyph format="MOBI" />
          </span>
          <span className="absolute bottom-[3%] start-[13%]">
            <UploadFormatGlyph format="AZW" />
          </span>
          <span className="absolute start-1 top-[30%] -translate-y-1/2">
            <UploadFormatGlyph format="AZW3" />
          </span>
        </div>
        <h2 className="mt-5 text-2xl font-bold text-text-primary">
          {t("sources:uploads.drop.title")}
        </h2>
        <p className="mt-2 text-sm text-text-muted">
          {t("sources:uploads.drop.message")}
        </p>
        <span className="sr-only">
          {t("sources:uploads.drop.supportedA11y")}
        </span>
      </section>
    </div>
  );
}

export function WebContentUploadProvider({
  children,
  enabled,
  scopeKey,
  executor = uploadLearningContentFileAndWait,
}: WebContentUploadProviderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const previousScopeRef = useRef(scopeKey);
  const reportedFailuresRef = useRef(new Set<string>());
  const [queue] = useState(
    () =>
      new ContentUploadQueue(executor, {
        onBatchSettled: ({ readyCount }) => {
          if (readyCount > 0) notifyContentUploadBatchCompleted();
        },
      }),
  );
  const snapshot = useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
    queue.getSnapshot,
  );
  const [dropActive, setDropActive] = useState(false);
  const [unsupportedSelection, setUnsupportedSelection] = useState<{
    fileName: string;
    rejectedCount: number;
  } | null>(null);

  const openFilePicker = useCallback(() => {
    if (enabled) inputRef.current?.click();
  }, [enabled]);

  const addFiles = useCallback(
    (files: readonly File[]): AddFilesResult => {
      if (!enabled) return { accepted: 0, rejected: files.length };
      const accepted = files.filter((file) =>
        isSupportedContentUploadFilename(file.name),
      );
      const rejectedFiles = files.filter(
        (file) => !isSupportedContentUploadFilename(file.name),
      );
      if (accepted.length > 0) queue.enqueue(accepted);
      if (rejectedFiles.length > 0) {
        setUnsupportedSelection({
          fileName: rejectedFiles[0]?.name ?? "",
          rejectedCount: rejectedFiles.length,
        });
      } else if (files.length > 0) {
        setUnsupportedSelection(null);
      }
      return { accepted: accepted.length, rejected: rejectedFiles.length };
    },
    [enabled, queue],
  );

  useEffect(() => {
    if (previousScopeRef.current === scopeKey) return;
    previousScopeRef.current = scopeKey;
    reportedFailuresRef.current.clear();
    setUnsupportedSelection(null);
    queue.reset();
  }, [queue, scopeKey]);

  useEffect(() => {
    if (!enabled) {
      dragDepthRef.current = 0;
      setDropActive(false);
      setUnsupportedSelection(null);
      reportedFailuresRef.current.clear();
      queue.reset();
    }
  }, [enabled, queue]);

  useEffect(
    () => () => {
      queue.reset();
    },
    [queue],
  );

  useEffect(() => {
    for (const item of snapshot.items) {
      if (item.phase !== "failed" || !item.failure) continue;
      const reportKey = `${item.id}:${item.attempt}`;
      if (reportedFailuresRef.current.has(reportKey)) continue;
      reportedFailuresRef.current.add(reportKey);
      reportWebActionFailure(item.failure, {
        operation: "content_upload.file.add",
      });
    }
    if (snapshot.totalCount === 0) reportedFailuresRef.current.clear();
  }, [snapshot]);

  useEffect(() => {
    if (!enabled) return;

    const resetDragState = () => {
      dragDepthRef.current = 0;
      setDropActive(false);
    };
    const handleDragEnter = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setDropActive(true);
    };
    const handleDragOver = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      setDropActive(true);
    };
    const handleDragLeave = () => {
      if (dragDepthRef.current === 0) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDropActive(false);
    };
    const handleDrop = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      const files = Array.from(event.dataTransfer?.files ?? []);
      resetDragState();
      addFiles(files);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") resetDragState();
    };

    window.addEventListener("dragenter", handleDragEnter);
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("drop", handleDrop);
    window.addEventListener("blur", resetDragState);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("dragenter", handleDragEnter);
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("drop", handleDrop);
      window.removeEventListener("blur", resetDragState);
      window.removeEventListener("keydown", handleKeyDown);
      resetDragState();
    };
  }, [addFiles, enabled]);

  const contextValue = useMemo<WebContentUploadContextValue>(
    () => ({
      snapshot,
      addFiles,
      openFilePicker,
      retry: (id) => queue.retry(id),
      retryAll: () => queue.retryAll(),
      clearSettled: () => queue.clearSettled(),
    }),
    [addFiles, openFilePicker, queue, snapshot],
  );

  return (
    <WebContentUploadContext.Provider value={contextValue}>
      {children}
      <input
        ref={inputRef}
        type="file"
        accept={CONTENT_UPLOAD_ACCEPT}
        multiple
        disabled={!enabled}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="content-upload-input"
        onChange={(event) => {
          addFiles(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
      {dropActive ? <ContentUploadDropOverlay /> : null}
      {unsupportedSelection ? (
        <ContentUploadUnsupportedNotice
          fileName={unsupportedSelection.fileName}
          rejectedCount={unsupportedSelection.rejectedCount}
          stacked={snapshot.totalCount > 0}
          onChooseAnother={() => {
            setUnsupportedSelection(null);
            openFilePicker();
          }}
          onDismiss={() => setUnsupportedSelection(null)}
        />
      ) : null}
      <ContentUploadProgressPanel
        clearSettled={() => queue.clearSettled()}
        openFilePicker={openFilePicker}
        retry={(id) => queue.retry(id)}
        snapshot={snapshot}
      />
    </WebContentUploadContext.Provider>
  );
}

export function AuthenticatedWebContentUploadProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { isAuthenticated, loading } = useAuth();
  const scopeKey = useSyncExternalStore(
    subscribeAuthSessionScope,
    getAuthSessionScope,
    () => null,
  );
  return (
    <WebContentUploadProvider
      enabled={isAuthenticated && !loading}
      scopeKey={scopeKey}
    >
      {children}
    </WebContentUploadProvider>
  );
}

export function useWebContentUploads(): WebContentUploadContextValue {
  const context = useContext(WebContentUploadContext);
  if (!context) {
    throw new Error(
      "useWebContentUploads must be used within WebContentUploadProvider",
    );
  }
  return context;
}
