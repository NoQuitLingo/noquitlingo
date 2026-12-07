import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Check,
  Download,
  FileText,
  Headphones,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  X,
} from "lucide-react";
import { audiobookApi, authService } from "@lumoralingo/api";
import type { AudiobookChapter } from "@lumoralingo/api";
import { getActionFailureFeedback } from "@lumoralingo/shared";
import type {
  AudioDownloadRecord,
  AudioDownloadTaskState,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";

import { useAudiobookPlayback } from "../../context/AudiobookPlaybackContext";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { transcribeAudiobook } from "../../api/audiobook";
import { useModalFocus } from "../../hooks/useModalFocus";
import { usePlayerNoticeClearance } from "../../hooks/usePlayerNoticeClearance";
import { NarrowAudioPlayer } from "../audio/NarrowAudioPlayer";
import {
  AudioPlayerListButton,
  DesktopAudioPlayerBar,
  DesktopAudioPlayerIdentity,
  DesktopAudioPlaybackControls,
  DesktopAudioSpeedControl,
} from "../podcast/DesktopAudioPlayerControls";
import {
  downloadAudiobookChapter,
  getLocalAudiobookProgress,
  listAudiobookDownloads,
  removeAudiobookBookDownloads,
  removeAudiobookDownload,
  subscribeAudiobookDownloads,
  supportsAudiobookDownloads,
} from "../../utils/audiobookDownloads";
import { resolveLargeCoverImageUrl } from "../../utils/coverResource";
import { resolveCoverImageUrl } from "../../utils/mediaUrl";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { registerAudiobookTranscriptionTask } from "../../utils/audiobookBackgroundTasks";
import { webAudioOwnership } from "../../services/WebAudioOwnership";
import { useToast } from "../ui/Toast";
import { ConfirmDialog } from "../ui";

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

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

export default function AudiobookPlayerBar() {
  const playback = useAudiobookPlayback();
  const ownership = useSyncExternalStore(
    webAudioOwnership.subscribe,
    webAudioOwnership.getSnapshot,
    webAudioOwnership.getSnapshot,
  );
  const { pathname, search, key: locationKey } = useLocation();
  const navigate = useNavigate();
  const { formatMessage, formatter, t } = useI18n();
  const canOpenIntensive =
    useOptionalDesktopRuntime()?.desktopRuntimeMode !== "local-only";

  const { addToast } = useToast();
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const [studyOptionsTrack, setStudyOptionsTrack] = useState<string | null>(
    null,
  );
  const studyOptionsPrefix = useId();
  const [removeDownloadsTarget, setRemoveDownloadsTarget] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [removingDownloads, setRemovingDownloads] = useState(false);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [speedExpanded, setSpeedExpanded] = useState(false);
  const [downloads, setDownloads] = useState<AudioDownloadRecord[]>([]);
  const [tasks, setTasks] = useState<Record<string, AudioDownloadTaskState>>(
    {},
  );

  const book = playback.book;
  const chapter = playback.chapter;
  const playerBarVisible = Boolean(
    book &&
    chapter &&
    ownership.kind === "audiobook-normal" &&
    !pathname.startsWith("/player/"),
  );
  const transcriptHandoff = useRef<object | null>(null);
  const closeChapters = useCallback(() => {
    transcriptHandoff.current = null;
    setStudyOptionsTrack(null);
    setChaptersOpen(false);
  }, []);
  useLayoutEffect(
    () => () => {
      transcriptHandoff.current = null;
    },
    [locationKey, playerBarVisible, chapter?.track_id, book?.id],
  );
  const chaptersDialogRef = useModalFocus<HTMLDivElement>({
    open: chaptersOpen && playerBarVisible,
    onClose: closeChapters,
  });
  usePlayerNoticeClearance(playerBarVisible);

  const isRss = book?.source_kind === "rss" || book?.id.startsWith("rss-");
  const canDownload = isRss && supportsAudiobookDownloads();
  const downloadedByTrack = useMemo(
    () => new Map(downloads.map((record) => [record.resourceId, record])),
    [downloads],
  );
  const speedIndex = SPEEDS.indexOf(
    playback.playbackRate as (typeof SPEEDS)[number],
  );

  const refreshDownloads = useCallback(async () => {
    if (!book) return;
    if (playback.contentOrigin === "local") {
      setDownloads([]);
      return;
    }
    const records = await listAudiobookDownloads(authService.getSessionScope());
    setDownloads(records.filter((record) => record.parentId === book.id));
  }, [book, playback.contentOrigin]);

  useEffect(() => {
    void refreshDownloads();
    return subscribeAudiobookDownloads(() => void refreshDownloads());
  }, [refreshDownloads]);

  useEffect(() => {
    if (playerBarVisible) return;
    closeChapters();
    setRemoveDownloadsTarget(null);
  }, [closeChapters, playerBarVisible]);

  const playChapter = useCallback(
    async (next: AudiobookChapter) => {
      if (!book) return;
      let startPositionSeconds = 0;
      try {
        const progress = await getLocalAudiobookProgress(
          book.id,
          playback.contentOrigin,
          authService.getSessionScope(),
        );
        if (progress?.trackId === next.track_id) {
          startPositionSeconds = progress.positionSeconds;
        }
      } catch {
        // Playback remains available even when the optional resume read fails.
      }
      await playback.playChapter(book, next, {
        contentOrigin: playback.contentOrigin,
        startPositionSeconds,
      });
    },
    [book, playback],
  );

  const downloadChapter = useCallback(
    async (next: AudiobookChapter) => {
      if (!book || !canDownload) return;
      try {
        await downloadAudiobookChapter({
          book,
          chapter: next,
          onProgress: (task) =>
            setTasks((current) => ({ ...current, [next.track_id]: task })),
        });
        setTasks((current) => {
          const updated = { ...current };
          delete updated[next.track_id];
          return updated;
        });
        await refreshDownloads();
      } catch (error) {
        reportWebActionFailure(error, {
          operation: "audiobook.player.download",
        });
        setTasks((current) => ({
          ...current,
          [next.track_id]: {
            resourceId: next.track_id,
            status: "failed",
            receivedBytes: current[next.track_id]?.receivedBytes ?? 0,
            totalBytes: next.file_size_bytes,
            errorCode: "download_failed",
          },
        }));
      }
    },
    [book, canDownload, refreshDownloads],
  );

  const downloadAll = useCallback(async () => {
    if (!book || downloadingAll) return;
    setDownloadingAll(true);
    try {
      const pending = [...book.chapters]
        .sort((left, right) => left.display_order - right.display_order)
        .filter(
          (item) =>
            item.availability === "available" &&
            !downloadedByTrack.has(item.track_id),
        );
      let cursor = 0;
      await Promise.all(
        Array.from({ length: Math.min(2, pending.length) }, async () => {
          while (cursor < pending.length) {
            const item = pending[cursor++];
            await downloadChapter(item);
          }
        }),
      );
    } finally {
      setDownloadingAll(false);
    }
  }, [book, downloadedByTrack, downloadChapter, downloadingAll]);

  const removeAllDownloads = useCallback(async () => {
    if (!removeDownloadsTarget || removingDownloads) return;
    setRemovingDownloads(true);
    try {
      if (playback.book?.id === removeDownloadsTarget.id) playback.stop();
      await removeAudiobookBookDownloads(removeDownloadsTarget.id);
      setRemoveDownloadsTarget(null);
      closeChapters();
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "audiobook.downloads.remove",
      });
      addToast(t("content:audiobook.removeDownloadsFailedNotice"), "error");
    } finally {
      setRemovingDownloads(false);
    }
  }, [
    addToast,
    closeChapters,
    playback,
    removeDownloadsTarget,
    removingDownloads,
    t,
  ]);

  const openTranscript = useCallback(
    async (next: AudiobookChapter) => {
      if (!book || !canOpenIntensive || transcriptHandoff.current) return;
      const runtimeIsCurrent = authService.captureRuntimeGuard();
      const handoff = {};
      transcriptHandoff.current = handoff;
      const isCurrent = () =>
        runtimeIsCurrent() && transcriptHandoff.current === handoff;
      try {
        if (!(await playback.pauseForIntensive()) || !isCurrent()) return;
        navigate(
          `/player/audiobook/${encodeURIComponent(book.id)}?origin=${encodeURIComponent(playback.contentOrigin)}&track=${next.track_index}`,
          { state: { from: `${pathname}${search}` } },
        );
        closeChapters();
      } catch {
        if (isCurrent()) addToast(t("content:audiobook.openFailed"), "error");
      } finally {
        if (transcriptHandoff.current === handoff)
          transcriptHandoff.current = null;
      }
    },
    [
      addToast,
      book,
      canOpenIntensive,
      closeChapters,
      navigate,
      pathname,
      playback,
      search,
      t,
    ],
  );

  const requestTranscript = useCallback(
    async (next: AudiobookChapter) => {
      if (!book) return;
      const runtimeIsCurrent = authService.captureRuntimeGuard();
      try {
        const taskOwnerScope = authService.getSessionScope();
        if (isRss) {
          await audiobookApi.transcribeTrack(book.id, next.track_id);
        } else {
          await transcribeAudiobook(
            book.id,
            next.track_index,
            false,
            undefined,
            playback.contentOrigin,
          );
        }
        if (!runtimeIsCurrent()) return;
        if (taskOwnerScope) {
          registerAudiobookTranscriptionTask({
            book,
            chapter: next,
            ownerScope: taskOwnerScope,
          });
        }
        // The app-lived observer owns confirmation and metadata refresh. An
        // accepted command is neither a ready transcript nor a failed refresh.
        addToast(t("content:audiobook.transcriptionBackground"), "success");
      } catch (error) {
        if (!runtimeIsCurrent()) return;

        reportWebActionFailure(error, {
          operation: "audiobook.player.transcription",
        });
        addToast(
          formatMessage(
            getActionFailureFeedback(error, {
              messageDescriptor: {
                id: "content:audiobook.transcriptionFailedMessage",
              },
            }).messageDescriptor,
          ),
          "error",
        );
      }
    },
    [addToast, book, formatMessage, isRss, playback.contentOrigin, t],
  );

  if (!book || !chapter || !playerBarVisible) {
    return null;
  }

  const coverUrl =
    resolveLargeCoverImageUrl(book) ??
    resolveCoverImageUrl(book.cover_image_url) ??
    null;
  const nextChapterOffline = playback.errorCode === "next_chapter_offline";
  const errorMessage = nextChapterOffline
    ? t("content:audiobook.nextChapterOffline")
    : playback.errorCode
      ? t("content:audiobook.tryAudioAgain")
      : null;

  const transport = {
    isPlaying: playback.isPlaying,
    isLoading: playback.isLoading,
    retry: Boolean(playback.errorCode),
    disabled: !playback.isReady && !playback.errorCode,
    skipDisabled: !playback.isReady,
    toggleLabel: t(
      playback.errorCode
        ? "content:audiobook.tryAudioAgain"
        : playback.isPlaying
          ? "content:audiobook.pauseAudiobook"
          : "content:audiobook.playAudiobook",
    ),
    backLabel: t("content:audiobook.skipBack"),
    forwardLabel: t("content:audiobook.skipForward"),
    onToggle: nextChapterOffline
      ? playback.playNext
      : playback.errorCode
        ? playback.retry
        : playback.toggle,
    onBack: () => playback.skip(-10),
    onForward: () => playback.skip(15),
  };
  const progress = {
    currentTime: playback.positionSeconds,
    duration: playback.durationSeconds,
    formatTime: formatClock,
    disabled: !playback.isReady,
    label: t("content:audiobook.seek"),
    valueText: `${formatClock(playback.positionSeconds)} / ${formatClock(playback.durationSeconds)}`,
    onSeek: playback.seek,
  };
  const chaptersLabel = t("content:audiobook.chapters");
  const hasUnreadyTranscripts =
    chaptersOpen &&
    book.chapters.some((item) => item.transcript_status !== "ready");
  const hasTranscriptColumn = canOpenIntensive || hasUnreadyTranscripts;
  const hasStudyOptionsColumn = canOpenIntensive && hasUnreadyTranscripts;
  const downloadControlClass = `col-start-1 row-start-1 flex size-11 items-center justify-center rounded-xl border border-border-default ${
    hasTranscriptColumn ? "me-2" : ""
  }`;
  const speedLabel = t("content:audiobook.playbackSpeed");
  const chapterList = {
    label: chaptersLabel,
    open: chaptersOpen,
    onOpen: () => setChaptersOpen(true),
  };

  return (
    <>
      <DesktopAudioPlayerBar
        className="hidden pb-safe lg:block"
        artworkKey={coverUrl}
        playing={playback.isPlaying && playback.isReady && !playback.errorCode}
        currentTime={progress.currentTime}
        duration={progress.duration}
        formatTime={progress.formatTime}
        progressDisabled={progress.disabled}
        progressLabel={progress.label}
        progressValueText={progress.valueText}
        onSeek={progress.onSeek}
        leading={
          <DesktopAudioPlayerIdentity
            coverFit="contain"
            coverUrl={coverUrl}
            isPlaying={playback.isPlaying}
            title={chapter.title}
            titleLabel={chapter.title}
            testId="desktop-audiobook-title"
            subtitle={errorMessage ?? book.title}
            subtitleIsStatus={Boolean(errorMessage)}
          />
        }
        playback={<DesktopAudioPlaybackControls {...transport} />}
        trailing={
          <>
            <AudioPlayerListButton {...chapterList} />
            <DesktopAudioSpeedControl
              expanded={speedExpanded}
              rateLabel={`${playback.playbackRate.toFixed(2).replace(/0$/, "")}×`}
              expandLabel={speedLabel}
              collapseLabel={speedLabel}
              decreaseLabel={t("content:audiobook.decreaseSpeed")}
              increaseLabel={t("content:audiobook.increaseSpeed")}
              canDecrease={speedIndex > 0}
              canIncrease={speedIndex >= 0 && speedIndex < SPEEDS.length - 1}
              onExpand={() => setSpeedExpanded(true)}
              onCollapse={() => setSpeedExpanded(false)}
              onDecrease={() =>
                playback.setPlaybackRate(SPEEDS[Math.max(0, speedIndex - 1)])
              }
              onIncrease={() =>
                playback.setPlaybackRate(
                  SPEEDS[Math.min(SPEEDS.length - 1, speedIndex + 1)],
                )
              }
            />
            <div className="hidden w-28 shrink-0 text-right font-mono text-xs text-text-muted sm:block">
              <span className="text-text-primary">
                {formatClock(playback.positionSeconds)}
              </span>
              <span className="mx-1">/</span>
              <span>{formatClock(playback.durationSeconds)}</span>
            </div>
            <button
              type="button"
              title={t("podcast:player.close")}
              aria-label={t("podcast:player.close")}
              onClick={playback.stop}
              className="rounded-full p-2 text-text-muted hover:bg-surface-raisedHover hover:text-status-error-fg"
            >
              <X className="h-5 w-5" />
            </button>
          </>
        }
      />

      <NarrowAudioPlayer
        track={{
          title: chapter.title,
          subtitle: book.title,
          coverUrl,
          statusText: errorMessage,
          progress,
          transport,
          list: chapterList,
          speed: {
            label: speedLabel,
            rate: playback.playbackRate,
            options: SPEEDS,
            onChange: playback.setPlaybackRate,
          },
          onStop: playback.stop,
        }}
        onDismiss={closeChapters}
      />

      {chaptersOpen ? (
        <div
          ref={chaptersDialogRef}
          className="fixed inset-0 z-[80] flex justify-end bg-text-primary/20"
          role="dialog"
          tabIndex={-1}
          aria-modal="true"
          aria-label={chaptersLabel}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeChapters();
          }}
        >
          <section className="flex h-full w-full max-w-2xl flex-col bg-surface-canvas shadow-float">
            <header className="flex h-14 shrink-0 items-center justify-between border-b border-border-subtle px-4">
              <div className="min-w-0">
                <h2 className="truncate font-semibold">{book.title}</h2>
                <p className="text-xs text-text-muted">
                  {t("content:audiobook.downloadCoverage", {
                    completed: formatter.formatNumber(downloads.length),
                    total: formatter.formatNumber(book.chapters.length),
                  })}
                </p>
              </div>
              <button
                type="button"
                aria-label={t("content:audiobook.closeChapters")}
                onClick={closeChapters}
                className="rounded-lg p-2 hover:bg-surface-raisedHover"
              >
                <X className="h-5 w-5" />
              </button>
            </header>
            {canDownload ? (
              <div className="flex shrink-0 flex-wrap gap-2 border-b border-border-subtle px-4 py-2">
                <button
                  type="button"
                  disabled={
                    downloadingAll || downloads.length >= book.chapters.length
                  }
                  onClick={() => void downloadAll()}
                  className="min-h-11 rounded-xl border border-border-default px-3 text-sm font-semibold disabled:opacity-40"
                >
                  {t("content:audiobook.downloadBook")}
                </button>
                {downloads.length > 0 ? (
                  <button
                    type="button"
                    onClick={() =>
                      setRemoveDownloadsTarget({
                        id: book.id,
                        title: book.title,
                      })
                    }
                    className="min-h-11 rounded-xl border border-border-default px-3 text-sm font-semibold"
                  >
                    {t("content:audiobook.removeDownloads")}
                  </button>
                ) : null}
              </div>
            ) : null}
            <div className="min-h-0 flex-1 overflow-y-auto pb-24">
              {[...book.chapters]
                .sort((left, right) => left.display_order - right.display_order)
                .map((item) => {
                  const downloaded = downloadedByTrack.has(item.track_id);
                  const task = tasks[item.track_id];
                  const pending =
                    task?.status === "preparing" ||
                    task?.status === "downloading";
                  const transcriptReady = item.transcript_status === "ready";
                  const transcriptFailed = item.transcript_status === "failed";
                  const transcriptPending = [
                    "preparing",
                    "queued",
                    "generating",
                  ].includes(item.transcript_status);
                  const transcriptLabel = t(
                    transcriptReady
                      ? "content:audiobook.studyWithTranscript"
                      : transcriptPending
                        ? "content:audiobook.transcribing"
                        : transcriptFailed
                          ? "content:audiobook.retryTranscript"
                          : "content:audiobook.generateTranscript",
                  );
                  const TranscriptIcon = transcriptReady
                    ? Headphones
                    : transcriptPending
                      ? Loader2
                      : transcriptFailed
                        ? RefreshCw
                        : FileText;
                  const hasTranscriptAction =
                    canOpenIntensive || !transcriptReady;
                  const hasStudyOption = canOpenIntensive && !transcriptReady;
                  const showStudyOption =
                    hasStudyOption && studyOptionsTrack === item.track_id;
                  const studyOptionsId = `${studyOptionsPrefix}-${item.track_index}`;
                  const optionsLabel = t("content:audiobook.openOptionsA11y", {
                    title: item.title,
                  });
                  return (
                    <div
                      key={item.track_id}
                      className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-b border-border-subtle px-4 py-3 ${
                        item.track_id === chapter.track_id
                          ? "bg-surface-subtle"
                          : ""
                      }`}
                    >
                      <button
                        type="button"
                        disabled={item.availability !== "available"}
                        onClick={() => void playChapter(item)}
                        className="min-h-11 min-w-0 text-start disabled:opacity-45"
                      >
                        <span className="line-clamp-2 text-sm font-semibold sm:line-clamp-1">
                          {formatter.formatNumber(item.display_order + 1)} ·{" "}
                          {item.title}
                        </span>
                        {!downloaded ? (
                          <span className="mt-1 block text-xs text-text-muted">
                            {t("content:audiobook.notDownloaded")}
                          </span>
                        ) : null}
                      </button>
                      <div
                        className={
                          hasTranscriptAction || canDownload
                            ? `grid items-center justify-end ${
                                hasTranscriptColumn
                                  ? "grid-cols-[auto_2.75rem_auto]"
                                  : "grid-cols-1"
                              }`
                            : "hidden"
                        }
                      >
                        {canDownload ? (
                          downloaded ? (
                            <button
                              type="button"
                              aria-label={t(
                                "content:audiobook.removeChapterDownload",
                                { title: item.title },
                              )}
                              onClick={() =>
                                void removeAudiobookDownload(
                                  book.id,
                                  item.track_id,
                                ).then(refreshDownloads)
                              }
                              className={downloadControlClass}
                            >
                              <Check className="h-5 w-5 text-status-success-fg" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={
                                pending || item.availability !== "available"
                              }
                              aria-label={
                                task?.status === "failed"
                                  ? t(
                                      "content:audiobook.retryChapterDownload",
                                      {
                                        title: item.title,
                                      },
                                    )
                                  : t("content:audiobook.downloadChapter", {
                                      title: item.title,
                                    })
                              }
                              onClick={() => void downloadChapter(item)}
                              className={`${downloadControlClass} disabled:opacity-40`}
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
                        {hasTranscriptAction ? (
                          <span
                            className="col-start-2 row-start-1"
                            title={transcriptLabel}
                          >
                            <button
                              type="button"
                              aria-label={transcriptLabel}
                              disabled={transcriptPending}
                              onClick={() =>
                                void (transcriptReady
                                  ? openTranscript(item)
                                  : requestTranscript(item))
                              }
                              className="flex size-11 items-center justify-center rounded-xl border border-border-default enabled:hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:pointer-events-none disabled:opacity-50"
                            >
                              <TranscriptIcon
                                className={`size-5 ${transcriptPending ? "motion-safe:animate-spin" : ""}`}
                                aria-hidden="true"
                              />
                            </button>
                          </span>
                        ) : null}
                        {hasStudyOptionsColumn ? (
                          <div className="col-start-3 row-start-1 ms-2 w-11">
                            {hasStudyOption ? (
                              <button
                                type="button"
                                aria-label={optionsLabel}
                                title={optionsLabel}
                                aria-expanded={showStudyOption}
                                aria-controls={
                                  showStudyOption ? studyOptionsId : undefined
                                }
                                onClick={() =>
                                  setStudyOptionsTrack(
                                    showStudyOption ? null : item.track_id,
                                  )
                                }
                                className="flex size-11 items-center justify-center rounded-xl text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
                              >
                                <MoreHorizontal
                                  className="size-5"
                                  aria-hidden="true"
                                />
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                      {showStudyOption ? (
                        <button
                          id={studyOptionsId}
                          type="button"
                          onClick={() => void openTranscript(item)}
                          className="col-span-full flex min-h-11 items-center justify-self-end gap-2 rounded-xl px-3 py-2 text-start text-sm leading-snug text-text-secondary hover:bg-surface-raisedHover hover:text-text-primary"
                        >
                          <Headphones
                            className="size-4 shrink-0"
                            aria-hidden="true"
                          />
                          <span className="[overflow-wrap:anywhere]">
                            {t("content:audiobook.openStudyPlayer")}
                          </span>
                        </button>
                      ) : null}
                    </div>
                  );
                })}
            </div>
          </section>
        </div>
      ) : null}
      <ConfirmDialog
        isOpen={removeDownloadsTarget !== null}
        onClose={() => setRemoveDownloadsTarget(null)}
        onConfirm={removeAllDownloads}
        title={t("content:audiobook.removeDownloads")}
        message={
          <>
            <strong className="block">{removeDownloadsTarget?.title}</strong>
            <p className="mt-2">
              {t("content:audiobook.removeRetainsLearning")}
            </p>
          </>
        }
        confirmText={t("content:audiobook.confirmRemoveDownloads")}
        confirmVariant="danger"
        confirmDisabled={removingDownloads}
      />
    </>
  );
}
