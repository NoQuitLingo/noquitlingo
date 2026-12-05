/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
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
  FileAudio,
  FileText,
  FileUp,
  Pause,
  Play,
  Plus,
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
  getAvailableContentUploadDestinations,
  useContentUploadSelection,
  type SelectedContentUpload,
  type ContentUploadQueueExecutor,
  type ContentUploadQueueItem,
  type ContentUploadQueueSnapshot,
} from "@lumoralingo/shared";

import { authService, type ContentUploadKind } from "@lumoralingo/api";
import {
  audiobookShelfLocalResource,
  comicDisplayStateLocalResource,
  comicShelfLocalResource,
  getLocalDataRuntime,
  libraryDirectoryLocalResource,
  libraryPageLocalResource,
} from "@lumoralingo/shared/local-data";
import { ContentUploadDestinationDialog } from "./ContentUploadDestinationDialog";
import {
  CONTENT_UPLOAD_ACCEPT,
  cancelContentUploadSession,
  createWebAudiobookFolderSource,
  createWebContentUploadSource,
  listActiveContentUploadSessions,
  notifyContentUploadBatchCompleted,
  uploadWebContentSourceAndWait,
  type WebContentUploadSource,
} from "../../api/contentUploads";
import {
  authFetch,
  getAuthSessionScope,
  subscribeAuthSessionScope,
} from "../../api/auth";
import { libraryHubPrimaryActionClass } from "../../components/library/libraryHubStyles";
import { useOptionalToast } from "../../components/ui/Toast";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import { useAuth } from "../../context/AuthContext";
import { useBottomNoticeClearance } from "../../hooks/useBottomNoticeClearance";
import { useFeatureEnabled } from "../../hooks/useFeatureEnabled";
import { useIncreasingProgress } from "../../hooks/useIncreasingProgress";
import { getWebClientCache } from "../../lib/webClientCache";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import {
  BOOKS_LIBRARY_SOURCE_ID,
  LOCAL_LIBRARY_PAGE_SIZE,
} from "../../views/sourceLibrary/booksLibraryQuery";

type AddFilesResult = {
  accepted: number;
  rejected: number;
};

interface WebContentUploadContextValue {
  enabled: boolean;
  snapshot: ContentUploadQueueSnapshot;
  addFiles: (
    files: readonly File[],
    destination?: ContentUploadKind,
  ) => AddFilesResult;
  addFolder: (files: readonly File[]) => AddFilesResult;
  openFilePicker: (destination?: ContentUploadKind) => void;
  openFolderPicker: () => void;
  canSelectFolders: boolean;
  pause: (id: string) => boolean;
  resume: (id: string) => boolean;
  cancel: (id: string) => Promise<boolean>;
  reselect: (id: string) => void;
  retry: (id: string) => boolean;
  retryAll: () => number;
  clearSettled: () => void;
}

interface WebContentUploadProviderProps {
  children: ReactNode;
  enabled: boolean;
  scopeKey: string | null;
  comicsEnabled?: boolean;
  executor?: ContentUploadQueueExecutor<WebContentUploadSource>;
}

const WebContentUploadContext =
  createContext<WebContentUploadContextValue | null>(null);

function markUploadShelvesForRefresh(
  scope: string,
  kinds: ReadonlySet<ContentUploadKind>,
) {
  const runtime = getLocalDataRuntime(getWebClientCache());
  if (runtime?.getAdmission()?.scope !== scope) return;

  if (kinds.has("audiobook"))
    runtime.requestResourceRefresh(audiobookShelfLocalResource(authFetch));
  if (kinds.has("comic")) {
    runtime.requestResourceRefresh(comicShelfLocalResource(authFetch));
    runtime.requestResourceRefresh(comicDisplayStateLocalResource(authFetch));
  }
  if (kinds.has("reading")) {
    // These exact resource identities do not depend on the reader's locale.
    runtime.requestResourceRefresh(
      libraryDirectoryLocalResource(authFetch, "en-US"),
    );
    runtime.requestResourceRefresh(
      libraryPageLocalResource(authFetch, {
        sourceId: BOOKS_LIBRARY_SOURCE_ID,
        locale: "en-US",
        limit: LOCAL_LIBRARY_PAGE_SIZE,
      }),
    );
  }
}

function isFileDrag(event: DragEvent): boolean {
  return (
    (event.dataTransfer?.files.length ?? 0) > 0 ||
    Array.from(event.dataTransfer?.types ?? []).includes("Files")
  );
}

function getUploadFailureCode(item: ContentUploadQueueItem): string {
  const failureCode =
    item.failure && typeof item.failure === "object" && "code" in item.failure
      ? item.failure.code
      : undefined;
  return (
    (typeof failureCode === "string" ? failureCode : undefined) ??
    item.upload?.error?.code ??
    ""
  );
}

function isFormatRejection(code: string): boolean {
  return (
    code === "content_upload.unsupported_format" ||
    code === "content_upload.format_mismatch" ||
    code === "content_upload.unsupported_audio_format"
  );
}

function isDefinitiveFormatRejection(item: ContentUploadQueueItem): boolean {
  return (
    item.phase === "failed" &&
    !item.retryable &&
    isFormatRejection(getUploadFailureCode(item))
  );
}

function getUploadErrorDescriptor(
  item: ContentUploadQueueItem,
): MessageDescriptor {
  const code = getUploadFailureCode(item);
  if (code === "content_upload.session_expired") {
    return describeMessage("sources:uploads.errors.expired");
  }
  if (
    code === "content_upload.insufficient_storage" ||
    code === "content_upload.storage_failed"
  ) {
    return describeMessage("sources:uploads.destination.storage");
  }
  if (code === "content_upload.protected_file") {
    return describeMessage("sources:uploads.errors.protectedFile");
  }
  if (isFormatRejection(code)) {
    return describeMessage("sources:uploads.errors.unsupportedFormat");
  }
  if (
    code === "content_upload.unsafe_archive" ||
    code === "content_upload.empty" ||
    code.startsWith("content_upload.invalid_")
  ) {
    return describeMessage(
      item.contentKind === "audiobook"
        ? "sources:uploads.errors.invalidAudiobook"
        : "sources:uploads.errors.invalidFile",
    );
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
  if (item.failure) {
    return getActionFailureFeedback(item.failure, {
      titleDescriptor: describeMessage("sources:uploads.errors.title"),
      messageDescriptor: describeMessage(
        "sources:uploads.errors.defaultMessage",
      ),
    }).messageDescriptor;
  }
  return describeMessage("sources:uploads.errors.defaultMessage");
}

function isCancellableTransfer(phase: ContentUploadQueueItem["phase"]) {
  return phase === "uploading" || phase === "paused" || phase === "reselect";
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
    case "paused":
      return t("sources:uploads.status.paused");
    case "checking":
      return t("sources:uploads.status.validating");
    case "reselect":
      return t("sources:uploads.status.reselect");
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
    case "canceled":
      return t("sources:uploads.status.canceled");
    case "expired":
      return t("sources:uploads.status.expired");
  }
}

function isSettledUploadPhase(phase: ContentUploadQueueItem["phase"]): boolean {
  return ["ready", "failed", "removed", "canceled", "expired"].includes(phase);
}

function UploadQueueRing({
  committedSizeBytes,
  current,
  failed,
  phase,
  ready,
  total,
  totalSizeBytes,
}: {
  committedSizeBytes: number;
  current: number;
  failed: boolean;
  phase: ContentUploadQueueItem["phase"];
  ready: boolean;
  total: number;
  totalSizeBytes: number;
}) {
  const transferring =
    (phase === "uploading" || phase === "paused") && totalSizeBytes > 0;
  const progress = transferring
    ? Math.min(100, Math.max(0, (committedSizeBytes / totalSizeBytes) * 100))
    : 25;
  const easeProgress = useIncreasingProgress(
    transferring && phase === "uploading" ? progress : null,
  );
  if (failed) {
    return (
      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-surface-raised text-text-primary">
        <AlertTriangle aria-hidden="true" className="h-5 w-5" />
      </span>
    );
  }
  if (phase === "canceled") {
    return (
      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-surface-raised text-text-muted">
        <X aria-hidden="true" className="h-5 w-5" />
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

  if (phase === "reselect") return null;
  return (
    <span
      aria-hidden="true"
      className="relative flex h-12 w-12 shrink-0 items-center justify-center"
    >
      <svg
        className={`h-12 w-12 ${transferring ? "-rotate-90" : "motion-safe:animate-spin"}`}
        viewBox="0 0 36 36"
      >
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
          className={`text-action-primary-bg ${easeProgress ? "motion-safe:transition-[stroke-dashoffset] motion-safe:duration-200 motion-safe:ease-out" : ""}`}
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

export function ContentUploadNoticeStack({
  children,
}: {
  children: ReactNode;
}) {
  const stackRef = useBottomNoticeClearance("--app-upload-notice-clearance");
  return (
    <div
      ref={stackRef}
      className="pointer-events-none fixed bottom-[calc(0.5rem+env(safe-area-inset-bottom,0px)+var(--app-mobile-bottom-nav-height,0px)+var(--app-player-notice-clearance,0px))] end-4 z-[85] flex flex-col items-end gap-2 lg:bottom-[calc(0.5rem+max(var(--app-player-notice-clearance,0px),var(--app-reader-notice-clearance,0px)))]"
    >
      {children}
    </div>
  );
}

export function ContentUploadProgressPanel({
  cancel,
  clearSettled,
  openFilePicker,
  pause,
  reselect,
  resume,
  retry,
  snapshot,
}: {
  cancel?: (id: string) => Promise<boolean>;
  clearSettled: () => void;
  openFilePicker: () => void;
  pause?: (id: string) => boolean;
  reselect?: (id: string) => void;
  resume?: (id: string) => boolean;
  retry: (id: string) => boolean;
  snapshot: ContentUploadQueueSnapshot;
}) {
  const { formatMessage, formatter, t } = useI18n();
  if (snapshot.totalCount === 0) return null;

  const activeItem =
    snapshot.items.find(
      (item) => !isSettledUploadPhase(item.phase) && item.phase !== "waiting",
    ) ?? snapshot.items.find((item) => !isSettledUploadPhase(item.phase));
  const failedItem = snapshot.items.find((item) =>
    ["failed", "removed", "expired"].includes(item.phase),
  );
  const displayItem =
    activeItem ??
    failedItem ??
    snapshot.items.find((item) => item.phase === "canceled") ??
    snapshot.items[snapshot.items.length - 1];
  if (!displayItem) return null;

  const itemIndex = snapshot.items.findIndex(
    (item) => item.id === displayItem.id,
  );
  const current = Math.max(1, itemIndex + 1);
  const failed = ["failed", "removed", "expired"].includes(displayItem.phase);
  const ready =
    !snapshot.isActive && snapshot.readyCount === snapshot.totalCount;
  const position = `${formatter.formatNumber(current)}/${formatter.formatNumber(
    snapshot.totalCount,
  )}`;
  const transferPercent =
    displayItem.totalSizeBytes > 0
      ? Math.min(
          1,
          Math.max(
            0,
            displayItem.committedSizeBytes / displayItem.totalSizeBytes,
          ),
        )
      : 0;
  const status = failed
    ? formatMessage(getUploadErrorDescriptor(displayItem))
    : ready
      ? t("sources:uploads.progress.completeTitle")
      : ["uploading", "paused"].includes(displayItem.phase) &&
          displayItem.totalSizeBytes > 0
        ? `${phaseLabel(displayItem.phase, t)} · ${formatter.formatNumber(transferPercent, { style: "percent", maximumFractionDigits: 0 })}`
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
      className="pointer-events-auto flex w-[min(27rem,calc(100vw-2rem))] items-center gap-3 rounded-2xl border border-border-default bg-surface-card/95 p-2 pe-3 shadow-soft backdrop-blur-xl sm:rounded-full"
      data-testid="content-upload-progress"
    >
      <UploadQueueRing
        key={displayItem.id}
        committedSizeBytes={displayItem.committedSizeBytes}
        current={current}
        failed={failed}
        phase={displayItem.phase}
        ready={ready}
        total={snapshot.totalCount}
        totalSizeBytes={displayItem.totalSizeBytes}
      />
      <div className="min-w-0 flex-1">
        <p
          className="truncate text-sm font-semibold text-text-primary"
          dir="auto"
          title={displayItem.name}
        >
          {displayItem.name}
        </p>
        <p
          className={
            ["uploading", "paused"].includes(displayItem.phase)
              ? "sr-only"
              : failed
                ? "mt-0.5 text-xs text-text-muted [overflow-wrap:anywhere] [text-wrap:pretty]"
                : "mt-0.5 truncate text-xs text-text-muted"
          }
          title={status}
        >
          {status}
          {!failed && snapshot.totalCount > 1 ? ` · ${position}` : null}
        </p>
        <span className="sr-only">{summary}</span>
      </div>
      {displayItem.phase === "reselect" && reselect ? (
        <button
          type="button"
          onClick={() => reselect(displayItem.id)}
          className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border border-border-default bg-surface-card px-3 text-xs font-semibold text-text-primary transition-colors hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/60"
        >
          <FileUp aria-hidden="true" className="h-3.5 w-3.5" />
          {t("sources:uploads.actions.reselect")}
        </button>
      ) : null}
      {displayItem.phase === "uploading" && pause ? (
        <button
          type="button"
          aria-label={t("sources:uploads.actions.pause")}
          onClick={() => pause(displayItem.id)}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/60"
        >
          <Pause aria-hidden="true" className="h-4 w-4" />
        </button>
      ) : null}
      {displayItem.phase === "paused" && resume ? (
        <button
          type="button"
          aria-label={t("sources:uploads.actions.resume")}
          onClick={() => resume(displayItem.id)}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/60"
        >
          <Play aria-hidden="true" className="h-4 w-4" />
        </button>
      ) : null}
      {cancel && isCancellableTransfer(displayItem.phase) ? (
        <button
          type="button"
          aria-label={t("common:actions.cancel")}
          onClick={() => void cancel(displayItem.id)}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/60"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      ) : null}
      {failed ? (
        displayItem.retryable ? (
          <RetryIconButton
            label={t("common:actions.retry")}
            description={displayItem.name}
            onClick={() => retry(displayItem.id)}
          />
        ) : (
          <button
            type="button"
            onClick={openFilePicker}
            className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border border-border-default bg-surface-card px-3 text-xs font-semibold text-text-primary transition-colors hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/60"
          >
            <UploadCloud aria-hidden="true" className="h-3.5 w-3.5" />
            {t("sources:uploads.actions.chooseAnother")}
          </button>
        )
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
  onChooseAnother,
  onDismiss,
  comicsEnabled,
  skippedCount = 0,
}: {
  onChooseAnother: () => void;
  onDismiss: () => void;
  comicsEnabled: boolean;
  skippedCount?: number;
}) {
  const { formatter, t } = useI18n();
  const message = skippedCount
    ? t("sources:uploads.destination.unsupportedSkipped", {
        count: skippedCount,
        formattedCount: formatter.formatNumber(skippedCount),
      })
    : t(
        comicsEnabled
          ? "sources:uploads.destination.unsupportedNotice"
          : "sources:uploads.destination.unsupportedWithoutComicsNotice",
      );

  return (
    <aside
      aria-label={message}
      data-testid="content-upload-unsupported"
      data-tone="neutral"
      role="alert"
      className="pointer-events-auto flex w-[min(25rem,calc(100vw-2rem))] items-center gap-3 rounded-2xl border border-border-default bg-surface-card/95 p-2 ps-3 shadow-soft backdrop-blur-xl sm:rounded-full"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-raised text-text-primary">
        <FileText aria-hidden="true" className="h-4 w-4" />
      </span>
      <p className="min-w-0 flex-1 break-words text-sm font-semibold text-text-primary [text-wrap:pretty]">
        {message}
      </p>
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
  variant = "secondary",
}: {
  onClick: () => void;
  variant?: "primary" | "secondary";
}) {
  const { t } = useI18n();
  const label = t("sources:uploads.actions.chooseFiles");
  const visibleLabel = variant === "primary" ? t("common:actions.add") : label;
  const Icon = variant === "primary" ? Plus : FileUp;

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => onClick()}
      className={
        variant === "primary"
          ? libraryHubPrimaryActionClass
          : "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border-default bg-surface-card text-sm font-semibold text-text-primary shadow-soft transition-colors hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/60 sm:h-10 sm:w-auto sm:gap-2 sm:px-4"
      }
    >
      <Icon aria-hidden="true" className="h-4 w-4" />
      <span className="hidden sm:block">{visibleLabel}</span>
    </button>
  );
}

function UploadFormatGlyph({
  format,
}: {
  format: "EPUB" | "PDF" | "MP3" | "MOBI" | "AZW" | "AZW3";
}) {
  const Icon =
    format === "MP3" ? FileAudio : format === "PDF" ? FileText : BookOpen;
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

export function ContentUploadDropOverlay({
  comicsEnabled = true,
}: {
  comicsEnabled?: boolean;
}) {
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
          <span className="absolute bottom-[16%] end-[4%]">
            <UploadFormatGlyph format="MP3" />
          </span>
          <span className="absolute bottom-0 start-1/2 -translate-x-1/2">
            <UploadFormatGlyph format="MOBI" />
          </span>
          <span className="absolute bottom-[16%] start-[4%]">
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
          {t(
            comicsEnabled
              ? "sources:uploads.destination.dropMessage"
              : "sources:uploads.destination.dropMessageWithoutComics",
          )}
        </p>
        <span className="sr-only">
          {t("sources:uploads.drop.supportedA11y")}{" "}
          {t("sources:uploads.selection.audiobookFormats")}{" "}
          {comicsEnabled ? t("sources:uploads.destination.formats") : null}
        </span>
      </section>
    </div>
  );
}

export function WebContentUploadProvider({
  children,
  enabled,
  scopeKey,
  comicsEnabled = true,
  executor = uploadWebContentSourceAndWait,
}: WebContentUploadProviderProps) {
  const { formatMessage } = useI18n();
  const addToast = useOptionalToast()?.addToast;
  const ownerToken = useMemo(
    () => ({ enabled, scopeKey }),
    [enabled, scopeKey],
  );
  const owner = useRef({
    token: ownerToken,
    current: authService.captureRuntimeGuard(),
  });
  useLayoutEffect(() => {
    owner.current = {
      token: ownerToken,
      current: authService.captureRuntimeGuard(),
    };
    return () => {
      owner.current = { token: ownerToken, current: () => false };
    };
  }, [ownerToken]);
  const isCurrentOwner = useCallback(
    () =>
      enabled &&
      Boolean(scopeKey) &&
      owner.current.token === ownerToken &&
      owner.current.current(),
    [enabled, ownerToken, scopeKey],
  );
  const inputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const pickerRef = useRef<{
    destination?: ContentUploadKind;
    isCurrent: () => boolean;
  } | null>(null);
  const batchScopeRef = useRef<{
    scope: string | null;
    isCurrent: () => boolean;
  } | null>(null);
  const canSelectFolders = useMemo(
    () =>
      typeof document !== "undefined" &&
      "webkitdirectory" in document.createElement("input"),
    [],
  );
  const reselectTargetRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    pickerRef.current = null;
    reselectTargetRef.current = null;
  }, [comicsEnabled]);
  const dragDepthRef = useRef(0);
  const previousScopeRef = useRef(scopeKey);
  const reportedFailuresRef = useRef(new Set<string>());
  const batchReadyKinds = useRef(new Set<ContentUploadKind>());
  const onBatchSettled = useCallback(() => {
    const completedScope = batchScopeRef.current;
    const readyKinds = batchReadyKinds.current;
    batchScopeRef.current = null;
    batchReadyKinds.current = new Set();
    if (
      readyKinds.size &&
      completedScope?.scope &&
      completedScope.isCurrent()
    ) {
      markUploadShelvesForRefresh(completedScope.scope, readyKinds);
      notifyContentUploadBatchCompleted(completedScope.scope, [...readyKinds]);
    }
  }, []);
  const [queue] = useState(
    // Constructor only stores event callbacks; it never invokes them or reads refs.
    // eslint-disable-next-line react-hooks/refs
    () =>
      new ContentUploadQueue<WebContentUploadSource>(
        async (source, options) => {
          const owner = batchScopeRef.current;
          const upload = await executor(source, options);
          if (
            upload.status === "ready" &&
            !options.signal?.aborted &&
            owner?.isCurrent()
          ) {
            batchReadyKinds.current.add(upload.content_kind);
          }
          return upload;
        },
        {
          cancelSession: (session, options) =>
            cancelContentUploadSession(session, options),
          onBatchSettled,
        },
      ),
  );
  const snapshot = useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
    queue.getSnapshot,
  );
  const enqueueSelected = useCallback(
    (sources: readonly SelectedContentUpload<File>[]) => {
      batchScopeRef.current ??= { scope: scopeKey, isCurrent: isCurrentOwner };
      queue.enqueue(
        sources.map(({ source, destination }) =>
          createWebContentUploadSource(source, destination),
        ),
      );
    },
    [isCurrentOwner, queue, scopeKey],
  );
  const selection = useContentUploadSelection<File>({
    scopeKey: enabled ? scopeKey : null,
    comicsEnabled,
    onConfirmed: enqueueSelected,
  });
  const requestSelection = selection.actions.request;
  const [dropActive, setDropActive] = useState(false);
  const [unsupportedSelection, setUnsupportedSelection] = useState<{
    skippedCount: number;
  } | null>(null);

  const openFilePicker = useCallback(
    (destination?: ContentUploadKind) => {
      if (!isCurrentOwner()) return;
      reselectTargetRef.current = null;
      if (destination === "comic" && !comicsEnabled) {
        pickerRef.current = null;
        setUnsupportedSelection({ skippedCount: 0 });
        return;
      }
      pickerRef.current = { destination, isCurrent: isCurrentOwner };
      inputRef.current?.click();
    },
    [comicsEnabled, isCurrentOwner],
  );

  const openFolderPicker = useCallback(() => {
    if (!isCurrentOwner() || !canSelectFolders) return;
    reselectTargetRef.current = null;
    pickerRef.current = {
      destination: "audiobook",
      isCurrent: isCurrentOwner,
    };
    folderInputRef.current?.click();
  }, [canSelectFolders, isCurrentOwner]);

  const addFiles = useCallback(
    (
      files: readonly File[],
      destination?: ContentUploadKind,
    ): AddFilesResult => {
      if (!isCurrentOwner()) return { accepted: 0, rejected: files.length };
      const result = requestSelection(files, destination);
      if (!result) return { accepted: 0, rejected: files.length };
      if (files.length > 0) {
        setUnsupportedSelection(
          result.rejected > 0
            ? { skippedCount: result.accepted > 0 ? result.rejected : 0 }
            : null,
        );
      }
      return result;
    },
    [isCurrentOwner, requestSelection],
  );

  const addFolder = useCallback(
    (files: readonly File[]): AddFilesResult => {
      if (!isCurrentOwner()) return { accepted: 0, rejected: files.length };
      const source = createWebAudiobookFolderSource(files);
      if (!source) return { accepted: 0, rejected: files.length };
      batchScopeRef.current ??= { scope: scopeKey, isCurrent: isCurrentOwner };
      queue.enqueue([source]);
      setUnsupportedSelection(null);
      return { accepted: files.length, rejected: 0 };
    },
    [isCurrentOwner, queue, scopeKey],
  );

  const reselect = useCallback(
    (id: string) => {
      if (!isCurrentOwner()) return;
      const item = queue
        .getSnapshot()
        .items.find((candidate) => candidate.id === id);
      if (!item || item.phase !== "reselect") return;
      if (item.contentKind === "comic" && !comicsEnabled) {
        setUnsupportedSelection({ skippedCount: 0 });
        return;
      }
      reselectTargetRef.current = id;
      pickerRef.current = {
        destination: item.contentKind,
        isCurrent: isCurrentOwner,
      };
      if (item.inputKind === "folder") folderInputRef.current?.click();
      else inputRef.current?.click();
    },
    [comicsEnabled, isCurrentOwner, queue],
  );

  useEffect(() => {
    if (previousScopeRef.current === scopeKey) return;
    previousScopeRef.current = scopeKey;
    pickerRef.current = null;
    reselectTargetRef.current = null;
    batchScopeRef.current = null;
    batchReadyKinds.current.clear();
    reportedFailuresRef.current.clear();
    setUnsupportedSelection(null);
    queue.reset();
  }, [queue, scopeKey]);

  useEffect(() => {
    if (!enabled) {
      pickerRef.current = null;
      reselectTargetRef.current = null;
      batchScopeRef.current = null;
      batchReadyKinds.current.clear();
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
    if (!enabled || !scopeKey) return;
    const controller = new AbortController();
    void listActiveContentUploadSessions({
      active: true,
      limit: 20,
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted || !isCurrentOwner()) return;
        if (result.items.length) {
          batchScopeRef.current ??= {
            scope: scopeKey,
            isCurrent: isCurrentOwner,
          };
        }
        queue.reattach(result.items);
      })
      .catch((error) => {
        if (controller.signal.aborted || !isCurrentOwner()) return;
        reportWebActionFailure(error, {
          operation: "content_upload.session.restore",
          severity: "warning",
        });
      });
    return () => controller.abort();
  }, [enabled, isCurrentOwner, queue, scopeKey]);

  useEffect(() => {
    if (!isCurrentOwner()) return;
    for (const item of snapshot.items) {
      if (item.phase !== "failed") continue;
      const isFormatNotice = addToast && isDefinitiveFormatRejection(item);
      if (!item.failure && !isFormatNotice) continue;
      const reportKey = `${item.id}:${item.attempt}`;
      if (reportedFailuresRef.current.has(reportKey)) continue;
      reportedFailuresRef.current.add(reportKey);
      if (item.failure) {
        reportWebActionFailure(item.failure, {
          operation: "content_upload.file.add",
        });
      }
      if (isFormatNotice)
        addToast(formatMessage(getUploadErrorDescriptor(item)), "warning");
    }
    if (snapshot.totalCount === 0) reportedFailuresRef.current.clear();
  }, [addToast, formatMessage, isCurrentOwner, snapshot]);

  const progressSnapshot = useMemo(() => {
    if (!addToast) return snapshot;
    const items = snapshot.items.filter(
      (item) => !isDefinitiveFormatRejection(item),
    );
    const skipped = snapshot.items.length - items.length;
    if (!skipped) return snapshot;
    return {
      ...snapshot,
      items,
      totalCount: snapshot.totalCount - skipped,
      finishedCount: snapshot.finishedCount - skipped,
      failedCount: snapshot.failedCount - skipped,
    };
  }, [addToast, snapshot]);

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

  const retry = useCallback(
    (id: string) => {
      if (!isCurrentOwner()) return false;
      const previousScope = batchScopeRef.current;
      batchScopeRef.current = { scope: scopeKey, isCurrent: isCurrentOwner };
      const retried = queue.retry(id);
      if (!retried) batchScopeRef.current = previousScope;
      return retried;
    },
    [isCurrentOwner, queue, scopeKey],
  );
  const retryAll = useCallback(() => {
    if (!isCurrentOwner()) return 0;
    const previousScope = batchScopeRef.current;
    batchScopeRef.current = { scope: scopeKey, isCurrent: isCurrentOwner };
    const retried = queue.retryAll();
    if (!retried) batchScopeRef.current = previousScope;
    return retried;
  }, [isCurrentOwner, queue, scopeKey]);

  const cancelTransfer = useCallback(
    async (id: string) => {
      if (!isCurrentOwner()) return false;
      const { items } = queue.getSnapshot();
      const current = items.find((item) => item.id === id);
      if (!current || !isCancellableTransfer(current.phase)) return false;
      if (current.contentKind === "reading") {
        // Retire the other waiting books before canceling this transfer so the
        // queue cannot start the next book ahead of the cancellation.
        for (const item of items) {
          if (item.contentKind === "reading" && item.phase === "waiting") {
            void queue.cancel(item.id);
          }
        }
      }
      return queue.cancel(id);
    },
    [isCurrentOwner, queue],
  );

  const contextValue = useMemo<WebContentUploadContextValue>(
    () => ({
      enabled,
      snapshot,
      addFiles,
      addFolder,
      openFilePicker,
      openFolderPicker,
      canSelectFolders,
      pause: (id) => queue.pause(id),
      resume: (id) => queue.resume(id),
      cancel: (id) => queue.cancel(id),
      reselect,
      retry,
      retryAll,
      clearSettled: () => queue.clearSettled(),
    }),
    [
      addFiles,
      addFolder,
      canSelectFolders,
      enabled,
      openFilePicker,
      openFolderPicker,
      queue,
      reselect,
      retry,
      retryAll,
      snapshot,
    ],
  );

  return (
    <WebContentUploadContext.Provider value={contextValue}>
      {children}
      {/* A late result from the old picker cannot consume a new picker intent. */}
      <input
        key={comicsEnabled ? "all-destinations" : "without-comics"}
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
          const files = Array.from(event.currentTarget.files ?? []);
          const targetId = reselectTargetRef.current;
          const picker = pickerRef.current;
          reselectTargetRef.current = null;
          pickerRef.current = null;
          event.currentTarget.value = "";
          if (!picker?.isCurrent()) return;
          if (targetId && files[0]) {
            const destination = picker.destination;
            if (
              !destination ||
              !getAvailableContentUploadDestinations(
                files[0].name,
                comicsEnabled,
              ).includes(destination)
            ) {
              setUnsupportedSelection({ skippedCount: 0 });
              return;
            }
            if (
              queue.reselect(
                targetId,
                createWebContentUploadSource(files[0], destination),
              )
            )
              setUnsupportedSelection(null);
          } else addFiles(files, picker.destination);
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        disabled={!enabled}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="content-upload-folder-input"
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          const source = createWebAudiobookFolderSource(files);
          const targetId = reselectTargetRef.current;
          const picker = pickerRef.current;
          reselectTargetRef.current = null;
          pickerRef.current = null;
          event.currentTarget.value = "";
          if (!picker?.isCurrent()) return;
          if (targetId && source) queue.reselect(targetId, source);
          else addFolder(files);
        }}
      />
      <ContentUploadDestinationDialog
        choices={selection.data.choices}
        canConfirm={selection.data.canConfirm}
        onChoose={selection.actions.choose}
        onConfirm={selection.actions.confirm}
        onCancel={selection.actions.cancel}
      />
      {dropActive ? (
        <ContentUploadDropOverlay comicsEnabled={comicsEnabled} />
      ) : null}
      <ContentUploadNoticeStack>
        {unsupportedSelection ? (
          <ContentUploadUnsupportedNotice
            comicsEnabled={comicsEnabled}
            skippedCount={unsupportedSelection.skippedCount}
            onChooseAnother={() => {
              setUnsupportedSelection(null);
              openFilePicker();
            }}
            onDismiss={() => setUnsupportedSelection(null)}
          />
        ) : null}
        <ContentUploadProgressPanel
          cancel={cancelTransfer}
          clearSettled={() => queue.clearSettled()}
          openFilePicker={openFilePicker}
          pause={(id) => queue.pause(id)}
          reselect={reselect}
          resume={(id) => queue.resume(id)}
          retry={retry}
          snapshot={progressSnapshot}
        />
      </ContentUploadNoticeStack>
    </WebContentUploadContext.Provider>
  );
}

export function AuthenticatedWebContentUploadProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { isAuthenticated, loading } = useAuth();
  const comicsEnabled = useFeatureEnabled("comics");
  const scopeKey = useSyncExternalStore(
    subscribeAuthSessionScope,
    getAuthSessionScope,
    () => null,
  );
  return (
    <WebContentUploadProvider
      enabled={isAuthenticated && !loading}
      scopeKey={scopeKey}
      comicsEnabled={comicsEnabled}
    >
      {children}
    </WebContentUploadProvider>
  );
}

export function useOptionalWebContentUploads(): WebContentUploadContextValue | null {
  return useContext(WebContentUploadContext);
}

export function useWebContentUploads(): WebContentUploadContextValue {
  const context = useOptionalWebContentUploads();
  if (!context) {
    throw new Error(
      "useWebContentUploads must be used within WebContentUploadProvider",
    );
  }
  return context;
}
