import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  Check,
  Download,
  FileText,
  Headphones,
  ListMusic,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Rss,
  Trash2,
  X,
} from "lucide-react";
import { audiobookApi, authService } from "@lumoralingo/api";
import type { AudiobookBook, AudiobookChapter } from "@lumoralingo/api";
import { createOfflineAudiobookBook as createOfflineBook } from "@lumoralingo/shared";
import type {
  AudioDownloadRecord,
  AudioDownloadTaskState,
  LocalAudiobookProgressRecord,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";

import {
  normalizeAudiobookContentOrigin,
  getAudiobookBookDetails,
  transcribeAudiobook,
  unsubscribeAudiobookFeed,
} from "../../api/audiobook";
import { useAudiobookPlayback } from "../../context/AudiobookPlaybackContext";
import CachedImage from "../../components/CachedImage";
import { BackIconButton } from "../../components/ui";
import { useToast } from "../../components/ui/Toast";
import { useModalFocus } from "../../hooks/useModalFocus";
import {
  downloadAudiobookChapter,
  listAudiobookDownloads,
  removeAudiobookBookDownloads,
  removeAudiobookDownload,
  subscribeAudiobookDownloads,
  supportsAudiobookDownloads,
} from "../../utils/audiobookDownloads";
import { resolveLargeCoverImageUrl } from "../../utils/coverResource";
import { resolveCoverImageUrl } from "../../utils/mediaUrl";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { navigateBackOr } from "../../utils/navigation";
import {
  reconcileAudiobookTranscriptionTasks,
  registerAudiobookTranscriptionTask,
} from "../../utils/audiobookBackgroundTasks";
import {
  loadAudiobookProgress,
  resolveAudiobookProgressConflict,
} from "../../utils/audiobookProgressPersistence";

function formatClock(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function chapterStateLabel(
  chapter: AudiobookChapter,
  downloaded: boolean,
  task: AudioDownloadTaskState | undefined,
  t: ReturnType<typeof useI18n>["t"],
) {
  if (downloaded) return t("content:audiobook.downloaded");
  if (task?.status === "preparing") {
    return t("content:audiobook.preparingDownload");
  }
  if (task?.status === "downloading") {
    return t("content:audiobook.downloading");
  }
  if (task?.status === "failed") {
    return t("content:audiobook.downloadFailed");
  }
  return t("content:audiobook.notDownloaded");
}

export default function AudiobookBookDetailsView() {
  const { bookId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { formatter, t } = useI18n();
  const { addToast } = useToast();
  const origin = useMemo(
    () => normalizeAudiobookContentOrigin(searchParams.get("origin")),
    [searchParams],
  );
  const progressOrigin = origin === "local" ? "local" : "remote";
  const [book, setBook] = useState<AudiobookBook | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [chapterIndex, setChapterIndex] = useState(() => {
    const raw = Number(searchParams.get("track") ?? 0);
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
  });
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const closeChapters = useCallback(() => setChaptersOpen(false), []);
  const chaptersDialogRef = useModalFocus<HTMLDivElement>({
    open: chaptersOpen,
    onClose: closeChapters,
  });
  const [confirmation, setConfirmation] = useState<
    "unsubscribe" | "remove" | null
  >(null);
  const [downloads, setDownloads] = useState<AudioDownloadRecord[]>([]);
  const [downloadTasks, setDownloadTasks] = useState<
    Record<string, AudioDownloadTaskState>
  >({});
  const downloadControllersRef = useRef(new Map<string, AbortController>());
  const audiobookPlayback = useAudiobookPlayback();
  const replaceActiveBook = audiobookPlayback.replaceBook;
  const [progressRecord, setProgressRecord] =
    useState<LocalAudiobookProgressRecord | null>(null);
  const initialResumeAppliedRef = useRef(false);

  const currentChapter = useMemo(
    () =>
      book?.chapters.find((chapter) => chapter.track_index === chapterIndex) ??
      book?.chapters.find((chapter) => chapter.availability === "available") ??
      null,
    [book?.chapters, chapterIndex],
  );
  const currentChapterIsActive = Boolean(
    book &&
    currentChapter &&
    audiobookPlayback.book?.id === book.id &&
    audiobookPlayback.contentOrigin === progressOrigin &&
    audiobookPlayback.chapter?.track_id === currentChapter.track_id,
  );
  const playing = currentChapterIsActive && audiobookPlayback.isPlaying;
  const audioLoading = currentChapterIsActive && audiobookPlayback.isLoading;
  const isRss = book?.source_kind === "rss" || bookId?.startsWith("rss-");
  const downloadsSupported = supportsAudiobookDownloads() && origin !== "local";
  const canDownload = Boolean(isRss && downloadsSupported);
  const downloadedByTrack = useMemo(
    () => new Map(downloads.map((record) => [record.resourceId, record])),
    [downloads],
  );

  useEffect(() => {
    const activeChapter = audiobookPlayback.chapter;
    if (
      !book ||
      audiobookPlayback.book?.id !== book.id ||
      audiobookPlayback.contentOrigin !== progressOrigin ||
      !activeChapter ||
      activeChapter.track_index === chapterIndex
    ) {
      return;
    }
    setChapterIndex(activeChapter.track_index);
    const next = new URLSearchParams(searchParams);
    next.set("track", String(activeChapter.track_index));
    setSearchParams(next, { replace: true });
  }, [
    audiobookPlayback.book?.id,
    audiobookPlayback.chapter,
    audiobookPlayback.contentOrigin,
    progressOrigin,
    book,
    chapterIndex,
    searchParams,
    setSearchParams,
  ]);

  const refreshDownloads = useCallback(async () => {
    if (!downloadsSupported) {
      setDownloads([]);
      return;
    }
    const ownerScope = authService.getSessionScope();
    const records = await listAudiobookDownloads(ownerScope);
    setDownloads(
      records.filter(
        (record) =>
          record.sourceType === "audiobook" && record.parentId === bookId,
      ),
    );
  }, [bookId, downloadsSupported]);

  useEffect(() => {
    void refreshDownloads();
    return subscribeAudiobookDownloads(() => void refreshDownloads());
  }, [refreshDownloads]);

  const refreshBook = useCallback(async () => {
    if (!bookId) return;
    setLoadFailed(false);
    try {
      const next = await getAudiobookBookDetails(bookId, origin);
      setBook(next);
      replaceActiveBook(next, progressOrigin);
      reconcileAudiobookTranscriptionTasks(next);
    } catch (error) {
      const retained =
        origin === "local"
          ? null
          : createOfflineBook(
              bookId,
              (
                await listAudiobookDownloads(authService.getSessionScope())
              ).filter((record) => record.parentId === bookId),
            );
      if (retained) {
        setBook(retained);
        setLoadFailed(false);
      } else {
        reportWebActionFailure(error, { operation: "audiobook.book.load" });
        setLoadFailed(true);
      }
    } finally {
      setLoading(false);
    }
  }, [bookId, origin, progressOrigin, replaceActiveBook]);

  useEffect(() => {
    void refreshBook();
  }, [refreshBook]);

  useEffect(() => {
    initialResumeAppliedRef.current = false;
    setProgressRecord(null);
  }, [bookId, progressOrigin]);

  useEffect(() => {
    if (!bookId || initialResumeAppliedRef.current) return;
    const ownerScope = authService.getSessionScope();
    if (!ownerScope) {
      initialResumeAppliedRef.current = true;
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    void loadAudiobookProgress({
      ownerScope,
      bookId,
      origin: progressOrigin,
      signal: controller.signal,
    })
      .then((progress) => {
        if (cancelled) return;
        initialResumeAppliedRef.current = true;
        setProgressRecord(progress);
        if (!progress) return;
        setChapterIndex(progress.trackIndex);
      })
      .catch((error) => {
        if (!cancelled) {
          reportWebActionFailure(error, {
            operation: "audiobook.progress.load",
            severity: "warning",
          });
          initialResumeAppliedRef.current = true;
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [bookId, progressOrigin]);

  const chooseProgressConflict = useCallback(
    async (choice: "device" | "server") => {
      if (!progressRecord?.conflict) return;
      const resolved = await resolveAudiobookProgressConflict({
        record: progressRecord,
        choice,
      });
      setProgressRecord(resolved);
      const selected =
        choice === "server" ? progressRecord.conflict.server : resolved;
      setChapterIndex(selected.trackIndex);
      if (
        currentChapterIsActive &&
        currentChapter?.track_index === selected.trackIndex
      ) {
        audiobookPlayback.seek(selected.positionSeconds);
      }
    },
    [
      audiobookPlayback,
      currentChapter?.track_index,
      currentChapterIsActive,
      progressRecord,
    ],
  );

  const selectChapter = useCallback(
    (chapter: AudiobookChapter, autoplay = false) => {
      setChapterIndex(chapter.track_index);
      const next = new URLSearchParams(searchParams);
      next.set("track", String(chapter.track_index));
      setSearchParams(next, { replace: true });
      setChaptersOpen(false);
      if (autoplay && book) {
        const startPositionSeconds =
          progressRecord?.trackId === chapter.track_id
            ? progressRecord.positionSeconds
            : 0;
        void audiobookPlayback.playChapter(book, chapter, {
          contentOrigin: progressOrigin,
          startPositionSeconds,
        });
      }
    },
    [
      audiobookPlayback,
      book,
      progressOrigin,
      progressRecord,
      searchParams,
      setSearchParams,
    ],
  );

  const togglePlay = useCallback(() => {
    if (!book || !currentChapter) return;
    if (currentChapterIsActive) {
      audiobookPlayback.toggle();
      return;
    }
    const startPositionSeconds =
      progressRecord?.trackId === currentChapter.track_id
        ? progressRecord.positionSeconds
        : 0;
    void audiobookPlayback.playChapter(book, currentChapter, {
      contentOrigin: progressOrigin,
      startPositionSeconds,
    });
  }, [
    audiobookPlayback,
    book,
    currentChapter,
    currentChapterIsActive,
    progressOrigin,
    progressRecord,
  ]);

  const startChapterDownload = useCallback(
    async (chapter: AudiobookChapter) => {
      if (!book || !canDownload) return;
      const isCurrent = authService.captureRuntimeGuard();
      const controller = new AbortController();
      downloadControllersRef.current.set(chapter.track_id, controller);
      try {
        await downloadAudiobookChapter({
          book,
          chapter,
          signal: controller.signal,
          onProgress: (task) => {
            if (isCurrent())
              setDownloadTasks((current) => ({
                ...current,
                [chapter.track_id]: task,
              }));
          },
        });
        if (!isCurrent()) return;
        setDownloadTasks((current) => {
          const next = { ...current };
          delete next[chapter.track_id];
          return next;
        });
        await refreshDownloads();
      } catch (error) {
        if (controller.signal.aborted || !isCurrent()) return;
        reportWebActionFailure(error, {
          operation: "audiobook.download.chapter",
        });
        setDownloadTasks((current) => ({
          ...current,
          [chapter.track_id]: {
            resourceId: chapter.track_id,
            status: "failed",
            receivedBytes: current[chapter.track_id]?.receivedBytes ?? 0,
            totalBytes: chapter.file_size_bytes,
            errorCode: "download_failed",
          },
        }));
      } finally {
        if (downloadControllersRef.current.get(chapter.track_id) === controller)
          downloadControllersRef.current.delete(chapter.track_id);
      }
    },
    [book, canDownload, refreshDownloads],
  );

  const startBookDownload = useCallback(async () => {
    if (!book || !canDownload) return;
    const isCurrent = authService.captureRuntimeGuard();
    const pending = book.chapters.filter(
      (chapter) =>
        chapter.availability === "available" &&
        !downloadedByTrack.has(chapter.track_id) &&
        !downloadControllersRef.current.has(chapter.track_id),
    );
    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length && isCurrent()) {
        const chapter = pending[cursor++];
        await startChapterDownload(chapter);
      }
    };
    await Promise.all([worker(), worker()]);
  }, [book, downloadedByTrack, canDownload, startChapterDownload]);

  const handleTranscript = useCallback(
    async (chapter: AudiobookChapter) => {
      if (!bookId) return;
      if (chapter.transcript_status === "ready") {
        navigate(
          `/player/audiobook/${encodeURIComponent(bookId)}?origin=${encodeURIComponent(origin)}&track=${chapter.track_index}`,
        );
        return;
      }
      try {
        const taskOwnerScope = authService.getSessionScope();
        if (isRss) {
          await audiobookApi.transcribeTrack(bookId, chapter.track_id);
        } else {
          await transcribeAudiobook(
            bookId,
            chapter.track_index,
            false,
            undefined,
            origin,
          );
        }
        if (book && taskOwnerScope) {
          registerAudiobookTranscriptionTask({
            book,
            chapter,
            ownerScope: taskOwnerScope,
          });
        }
        addToast(t("content:audiobook.transcriptionBackground"), "success");
        await refreshBook();
      } catch (error) {
        reportWebActionFailure(error, {
          operation: "audiobook.transcription.start",
        });
        addToast(t("content:audiobook.transcriptionFailedMessage"), "error");
      }
    },
    [addToast, book, bookId, isRss, navigate, origin, refreshBook, t],
  );

  useEffect(() => {
    if (
      !book?.chapters.some((chapter) =>
        ["preparing", "queued", "generating"].includes(
          chapter.transcript_status,
        ),
      )
    )
      return;
    const timer = window.setInterval(() => void refreshBook(), 4000);
    return () => window.clearInterval(timer);
  }, [book?.chapters, refreshBook]);

  useEffect(() => {
    if (!confirmation) return;
    const reset = () => setConfirmation(null);
    window.addEventListener("blur", reset);
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") reset();
    };
    window.addEventListener("keydown", keydown);
    return () => {
      window.removeEventListener("blur", reset);
      window.removeEventListener("keydown", keydown);
    };
  }, [confirmation]);

  if (!bookId) return null;
  if (loading) {
    return (
      <div className="h-safe-viewport-titlebar flex items-center justify-center bg-surface-canvas">
        <Loader2 className="h-8 w-8 animate-spin text-action-primary-bg" />
      </div>
    );
  }
  if (!book || loadFailed) {
    return (
      <div className="h-safe-viewport-titlebar flex flex-col items-center justify-center gap-4 bg-surface-canvas px-6 text-center">
        <p className="font-semibold text-text-primary">
          {t("content:audiobook.readerUnavailable")}
        </p>
        <p className="text-sm text-text-muted">
          {t("content:audiobook.openFailed")}
        </p>
        <button
          type="button"
          onClick={() => void refreshBook()}
          className="min-h-11 rounded-xl bg-action-primary-bg px-4 font-semibold text-text-inverse"
        >
          {t("common:actions.retry")}
        </button>
      </div>
    );
  }

  const currentDownload = currentChapter
    ? downloadedByTrack.get(currentChapter.track_id)
    : undefined;
  const batchActive = Object.values(downloadTasks).some(
    (task) => task.status === "preparing" || task.status === "downloading",
  );
  const downloadedCount = downloads.length;
  const coverUrl =
    resolveLargeCoverImageUrl(book) ??
    resolveCoverImageUrl(book.cover_image_url) ??
    null;
  const retainedCoverUrl =
    coverUrl && /^(?:blob:|data:)/i.test(coverUrl) ? coverUrl : null;

  return (
    <div className="h-safe-viewport-titlebar flex flex-col bg-surface-canvas text-text-primary">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border-subtle px-4 sm:px-6">
        <BackIconButton
          label={t("content:audiobook.backToAudiobooks")}
          onClick={() => navigateBackOr(navigate, "/audiobook")}
        />
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {book.title}
        </h1>
        <button
          type="button"
          onClick={() => setChaptersOpen(true)}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-border-default px-3 text-sm font-semibold"
        >
          <ListMusic className="h-4 w-4" />
          {t("content:audiobook.chapters")}
        </button>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-5 py-8 pb-32 sm:px-8">
        <section className="mx-auto grid max-w-5xl gap-8 lg:grid-cols-[16rem_minmax(0,1fr)]">
          <div className="mx-auto w-full max-w-64">
            <div className="relative flex aspect-[3/4] items-center justify-center overflow-hidden rounded-2xl border border-border-default bg-surface-raised shadow-card">
              <Headphones className="h-14 w-14 text-text-muted" />
              {retainedCoverUrl ? (
                <img
                  src={retainedCoverUrl}
                  alt=""
                  className="absolute inset-0 h-full w-full object-contain"
                />
              ) : coverUrl ? (
                <CachedImage
                  src={coverUrl}
                  alt=""
                  loading="eager"
                  className="absolute inset-0 h-full w-full object-contain"
                />
              ) : null}
            </div>
          </div>
          <div className="min-w-0 self-center">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wider text-text-muted">
              {isRss ? <Rss className="h-4 w-4" /> : null}
              <span>
                {book.provenance_label || t("content:audiobook.singular")}
              </span>
              {currentDownload ? (
                <span className="rounded-full bg-status-success-fg/15 px-2 py-1 text-status-success-fg">
                  {t("content:audiobook.downloaded")}
                </span>
              ) : null}
            </div>
            <h2 className="mt-3 text-3xl font-bold sm:text-4xl">
              {book.title}
            </h2>
            {book.author ? (
              <p className="mt-2 text-lg text-text-secondary">{book.author}</p>
            ) : null}
            {currentChapter ? (
              <p className="mt-5 text-sm font-semibold text-text-secondary">
                {currentChapter.title} ·{" "}
                {formatter.formatNumber(currentChapter.display_order + 1)} /{" "}
                {formatter.formatNumber(book.chapters.length)}
              </p>
            ) : null}
            {book.description ? (
              <p className="mt-5 line-clamp-5 max-w-2xl text-sm leading-6 text-text-secondary">
                {book.description}
              </p>
            ) : null}

            <div
              data-testid="audiobook-book-actions"
              className="mt-7 flex min-h-12 flex-wrap items-center gap-2"
            >
              {isRss && book.subscribed !== false ? (
                <button
                  type="button"
                  aria-label={t("content:audiobook.unsubscribe")}
                  title={t("content:audiobook.unsubscribe")}
                  onClick={() => {
                    if (confirmation !== "unsubscribe") {
                      setConfirmation("unsubscribe");
                      return;
                    }
                    if (!book.feed_id) return;
                    void unsubscribeAudiobookFeed(book.feed_id)
                      .then(() => setBook({ ...book, subscribed: false }))
                      .catch((error) =>
                        reportWebActionFailure(error, {
                          operation: "audiobook.unsubscribe",
                        }),
                      )
                      .finally(() => setConfirmation(null));
                  }}
                  className={`inline-flex h-11 min-w-11 items-center justify-center rounded-xl border px-3 text-sm font-semibold ${
                    confirmation === "unsubscribe"
                      ? "border-action-destructive-bg text-action-destructive-bg"
                      : "border-border-default"
                  }`}
                >
                  {confirmation === "unsubscribe"
                    ? t("content:audiobook.confirmUnsubscribe")
                    : t("content:audiobook.subscribed")}
                </button>
              ) : null}
              <button
                type="button"
                aria-label={
                  playing
                    ? t("content:audiobook.pauseAudiobook")
                    : t("content:audiobook.playAudiobook")
                }
                title={
                  playing
                    ? t("content:audiobook.pauseAudiobook")
                    : t("content:audiobook.playAudiobook")
                }
                disabled={!currentChapter || audioLoading}
                onClick={togglePlay}
                className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-action-primary-bg text-text-inverse disabled:opacity-50"
              >
                {playing ? (
                  <Pause className="h-5 w-5" />
                ) : (
                  <Play className="h-5 w-5" />
                )}
              </button>
              {canDownload ? (
                <button
                  type="button"
                  aria-label={t("content:audiobook.downloadBook")}
                  title={t("content:audiobook.downloadBook")}
                  disabled={
                    batchActive || downloadedCount === book.chapters.length
                  }
                  onClick={() => void startBookDownload()}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-border-default disabled:opacity-40"
                >
                  {batchActive ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <Download className="h-5 w-5" />
                  )}
                </button>
              ) : null}
              {canDownload && downloadedCount > 0 ? (
                <button
                  type="button"
                  aria-label={t("content:audiobook.removeDownloads")}
                  title={t("content:audiobook.removeDownloads")}
                  onClick={() => {
                    if (confirmation !== "remove") {
                      setConfirmation("remove");
                      return;
                    }
                    void removeAudiobookBookDownloads(book.id)
                      .then(() => refreshDownloads())
                      .finally(() => setConfirmation(null));
                  }}
                  className={`inline-flex h-11 min-w-11 items-center justify-center rounded-xl border px-3 ${
                    confirmation === "remove"
                      ? "border-action-destructive-bg text-action-destructive-bg"
                      : "border-border-default"
                  }`}
                >
                  {confirmation === "remove" ? (
                    <span className="text-sm font-semibold">
                      {t("content:audiobook.confirmRemoveDownloads")}
                    </span>
                  ) : (
                    <Trash2 className="h-5 w-5" />
                  )}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setChaptersOpen(true)}
                className="inline-flex h-11 items-center gap-2 rounded-xl border border-border-default px-3 text-sm font-semibold"
              >
                <ListMusic className="h-4 w-4" />
                {t("content:audiobook.chapters")}
              </button>
            </div>
            {confirmation ? (
              <p className="mt-2 text-xs text-text-muted" role="status">
                {confirmation === "unsubscribe"
                  ? t("content:audiobook.unsubscribeRetainsDownloads")
                  : t("content:audiobook.removeRetainsLearning")}
              </p>
            ) : null}
            {progressRecord?.conflict ? (
              <div
                className="mt-4 rounded-xl border border-status-warning-fg/40 bg-status-warning-fg/10 p-3"
                role="alert"
              >
                <p className="text-sm font-semibold">
                  {t("content:audiobook.progressConflictTitle")}
                </p>
                <p className="mt-1 text-xs text-text-secondary">
                  {t("content:audiobook.progressConflictDescription")}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void chooseProgressConflict("device")}
                    className="min-h-11 rounded-xl bg-action-primary-bg px-3 text-sm font-semibold text-text-inverse"
                  >
                    {t("content:audiobook.useDevicePosition", {
                      position: formatClock(progressRecord.positionSeconds),
                    })}
                  </button>
                  <button
                    type="button"
                    onClick={() => void chooseProgressConflict("server")}
                    className="min-h-11 rounded-xl border border-border-default px-3 text-sm font-semibold"
                  >
                    {t("content:audiobook.useSyncedPosition", {
                      position: formatClock(
                        progressRecord.conflict.server.positionSeconds,
                      ),
                    })}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </section>
      </main>

      {chaptersOpen ? (
        <div
          ref={chaptersDialogRef}
          className="fixed inset-0 z-[80] flex justify-end bg-text-primary/20"
          role="dialog"
          aria-modal="true"
          aria-label={t("content:audiobook.chapters")}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setChaptersOpen(false);
          }}
        >
          <section className="flex h-full w-full max-w-2xl flex-col bg-surface-canvas shadow-float">
            <header className="flex h-14 shrink-0 items-center justify-between border-b border-border-subtle px-4">
              <div>
                <h2 className="font-semibold">
                  {t("content:audiobook.chapters")}
                </h2>
                {canDownload ? (
                  <p className="text-xs text-text-muted">
                    {t("content:audiobook.downloadCoverage", {
                      completed: formatter.formatNumber(downloadedCount),
                      total: formatter.formatNumber(book.chapters.length),
                    })}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                aria-label={t("content:audiobook.closeChapters")}
                onClick={() => setChaptersOpen(false)}
                className="rounded-lg p-2 hover:bg-surface-raisedHover"
              >
                <X className="h-5 w-5" />
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {[...book.chapters]
                .sort((a, b) => a.display_order - b.display_order)
                .map((chapter) => {
                  const downloaded = downloadedByTrack.has(chapter.track_id);
                  const task = downloadTasks[chapter.track_id];
                  const pending =
                    task?.status === "preparing" ||
                    task?.status === "downloading";
                  return (
                    <div
                      key={chapter.track_id}
                      className={`grid gap-3 border-b border-border-subtle px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] ${
                        chapter.track_id === currentChapter?.track_id
                          ? "bg-surface-subtle"
                          : ""
                      }`}
                    >
                      <button
                        type="button"
                        disabled={chapter.availability !== "available"}
                        onClick={() => selectChapter(chapter, true)}
                        className="flex min-h-11 min-w-0 items-center gap-3 text-start disabled:opacity-45"
                      >
                        <span className="w-7 shrink-0 text-center text-text-muted">
                          {chapter.track_id === currentChapter?.track_id &&
                          playing ? (
                            <Pause className="h-4 w-4" />
                          ) : (
                            <Play className="h-4 w-4" />
                          )}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold">
                            {formatter.formatNumber(chapter.display_order + 1)}{" "}
                            · {chapter.title}
                          </span>
                          <span className="mt-1 block text-xs text-text-muted">
                            {canDownload ? (
                              <>
                                {chapterStateLabel(
                                  chapter,
                                  downloaded,
                                  task,
                                  t,
                                )}{" "}
                                ·{" "}
                              </>
                            ) : null}
                            {chapter.transcript_status === "ready"
                              ? t("content:audiobook.transcriptReady")
                              : chapter.transcript_status === "failed"
                                ? t(
                                    "content:audiobook.transcriptFailedAudioAvailable",
                                  )
                                : t("content:audiobook.transcriptMissing")}
                          </span>
                        </span>
                      </button>
                      <div className="flex items-center justify-end gap-2">
                        {canDownload ? (
                          downloaded ? (
                            <button
                              type="button"
                              aria-label={t(
                                "content:audiobook.removeChapterDownload",
                                {
                                  title: chapter.title,
                                },
                              )}
                              title={t("content:audiobook.removeDownload")}
                              onClick={() =>
                                void removeAudiobookDownload(
                                  book.id,
                                  chapter.track_id,
                                ).then(() => refreshDownloads())
                              }
                              className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-border-default"
                            >
                              <Check className="h-5 w-5 text-status-success-fg" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={
                                pending || chapter.availability !== "available"
                              }
                              aria-label={
                                task?.status === "failed"
                                  ? t(
                                      "content:audiobook.retryChapterDownload",
                                      {
                                        title: chapter.title,
                                      },
                                    )
                                  : t("content:audiobook.downloadChapter", {
                                      title: chapter.title,
                                    })
                              }
                              title={t("content:audiobook.downloadChapter", {
                                title: chapter.title,
                              })}
                              onClick={() => void startChapterDownload(chapter)}
                              className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-border-default disabled:opacity-40"
                            >
                              {pending ? (
                                <Loader2 className="h-5 w-5 animate-spin" />
                              ) : task?.status === "failed" ? (
                                <RefreshCw className="h-5 w-5" />
                              ) : (
                                <Download className="h-5 w-5" />
                              )}
                            </button>
                          )
                        ) : null}
                        <button
                          type="button"
                          disabled={[
                            "preparing",
                            "queued",
                            "generating",
                          ].includes(chapter.transcript_status)}
                          onClick={() => void handleTranscript(chapter)}
                          className="inline-flex min-h-11 min-w-48 items-center justify-center gap-2 rounded-xl border border-border-default px-3 text-sm font-semibold disabled:opacity-50"
                        >
                          {chapter.transcript_status === "ready" ? (
                            <Headphones className="h-4 w-4" />
                          ) : chapter.transcript_status === "failed" ? (
                            <RefreshCw className="h-4 w-4" />
                          ) : ["preparing", "queued", "generating"].includes(
                              chapter.transcript_status,
                            ) ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <FileText className="h-4 w-4" />
                          )}
                          {chapter.transcript_status === "ready"
                            ? t("content:audiobook.intensiveListening")
                            : chapter.transcript_status === "failed"
                              ? t("content:audiobook.retryTranscript")
                              : ["preparing", "queued", "generating"].includes(
                                    chapter.transcript_status,
                                  )
                                ? t("content:audiobook.transcribing")
                                : t("content:audiobook.generateTranscript")}
                        </button>
                      </div>
                    </div>
                  );
                })}
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
