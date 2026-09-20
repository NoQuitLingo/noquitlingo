import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Check,
  Download,
  FileText,
  Headphones,
  ListMusic,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { audiobookApi, authService } from "@lumoralingo/api";
import type { AudiobookChapter } from "@lumoralingo/api";
import type {
  AudioDownloadRecord,
  AudioDownloadTaskState,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";

import { useAudiobookPlayback } from "../../context/AudiobookPlaybackContext";
import {
  getAudiobookBookDetails,
  transcribeAudiobook,
} from "../../api/audiobook";
import { useModalFocus } from "../../hooks/useModalFocus";
import {
  DesktopAudioPlaybackControls,
  DesktopAudioPlayerBarLayout,
  DesktopAudioSpeedControl,
} from "../podcast/DesktopAudioPlayerControls";
import {
  downloadAudiobookChapter,
  getLocalAudiobookProgress,
  listAudiobookDownloads,
  removeAudiobookDownload,
  subscribeAudiobookDownloads,
} from "../../utils/audiobookDownloads";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import {
  reconcileAudiobookTranscriptionTasks,
  registerAudiobookTranscriptionTask,
} from "../../utils/audiobookBackgroundTasks";
import { webAudioOwnership } from "../../services/WebAudioOwnership";
import { useToast } from "../ui/Toast";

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
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { formatter, t } = useI18n();
  const { addToast } = useToast();
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const closeChapters = useCallback(() => setChaptersOpen(false), []);
  const chaptersDialogRef = useModalFocus<HTMLDivElement>({
    open: chaptersOpen,
    onClose: closeChapters,
  });
  const [speedExpanded, setSpeedExpanded] = useState(false);
  const [downloads, setDownloads] = useState<AudioDownloadRecord[]>([]);
  const [tasks, setTasks] = useState<Record<string, AudioDownloadTaskState>>(
    {},
  );

  const book = playback.book;
  const chapter = playback.chapter;
  const isRss = book?.source_kind === "rss" || book?.id.startsWith("rss-");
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
    if (ownership.kind !== "audiobook-normal") setChaptersOpen(false);
  }, [ownership.kind]);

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
      if (!book || !isRss) return;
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
    [book, isRss, refreshDownloads],
  );

  const openTranscript = useCallback(
    async (next: AudiobookChapter) => {
      if (!book) return;
      if (next.transcript_status === "ready") {
        playback.pause();
        setChaptersOpen(false);
        navigate(
          `/player/audiobook/${encodeURIComponent(book.id)}?origin=${encodeURIComponent(playback.contentOrigin)}&track=${next.track_index}`,
          { state: { from: `${pathname}${window.location.search}` } },
        );
        return;
      }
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
        if (taskOwnerScope) {
          registerAudiobookTranscriptionTask({
            book,
            chapter: next,
            ownerScope: taskOwnerScope,
          });
        }
        addToast(t("content:audiobook.transcriptionBackground"), "success");
        const refreshed = await getAudiobookBookDetails(
          book.id,
          playback.contentOrigin,
        );
        reconcileAudiobookTranscriptionTasks(refreshed);
        playback.replaceBook(refreshed, playback.contentOrigin);
      } catch (error) {
        reportWebActionFailure(error, {
          operation: "audiobook.player.transcription",
        });
        addToast(t("content:audiobook.transcriptionFailedMessage"), "error");
      }
    },
    [addToast, book, isRss, navigate, pathname, playback, t],
  );

  if (
    !book ||
    !chapter ||
    ownership.kind !== "audiobook-normal" ||
    pathname.startsWith("/player/")
  ) {
    return null;
  }

  const coverUrl = book.cover_image_url
    ? resolveBackendResourceUrl(book.cover_image_url, {
        accessTokenFallback: "auto",
      })
    : null;
  const errorMessage =
    playback.errorCode === "next_chapter_offline"
      ? t("content:audiobook.nextChapterOffline")
      : playback.errorCode
        ? t("content:audiobook.tryAudioAgain")
        : null;

  return (
    <>
      <div className="fixed inset-x-0 bottom-0 z-[70] border-t border-border-default bg-surface-card pb-safe shadow-float">
        <div className="px-4 pt-2">
          <input
            aria-label={t("content:audiobook.seek")}
            type="range"
            min={0}
            max={Math.max(1, playback.durationSeconds)}
            step={0.1}
            value={Math.min(
              playback.positionSeconds,
              Math.max(1, playback.durationSeconds),
            )}
            disabled={!playback.isReady}
            onChange={(event) => playback.seek(Number(event.target.value))}
            className="w-full accent-action-primary-bg"
          />
        </div>
        <DesktopAudioPlayerBarLayout
          leading={
            <div className="flex min-w-0 items-center gap-3">
              {coverUrl ? (
                <img
                  src={coverUrl}
                  alt=""
                  className="hidden h-12 w-9 shrink-0 rounded object-cover sm:block"
                />
              ) : null}
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">
                  {chapter.title}
                </p>
                <p
                  className={`truncate font-mono text-xs ${
                    errorMessage ? "text-status-warning-fg" : "text-text-muted"
                  }`}
                  role={errorMessage ? "status" : undefined}
                >
                  {errorMessage ??
                    `${formatClock(playback.positionSeconds)} / ${formatClock(playback.durationSeconds)}`}
                </p>
              </div>
            </div>
          }
          playback={
            <DesktopAudioPlaybackControls
              isPlaying={playback.isPlaying}
              isLoading={playback.isLoading}
              disabled={!playback.isReady && !playback.errorCode}
              toggleLabel={
                playback.isPlaying
                  ? t("content:audiobook.pauseAudiobook")
                  : t("content:audiobook.playAudiobook")
              }
              backLabel={t("content:audiobook.skipBack")}
              forwardLabel={t("content:audiobook.skipForward")}
              onToggle={playback.errorCode ? playback.retry : playback.toggle}
              onBack={() => playback.skip(-10)}
              onForward={() => playback.skip(15)}
            />
          }
          trailing={
            <>
              <DesktopAudioSpeedControl
                expanded={speedExpanded}
                rateLabel={`${playback.playbackRate.toFixed(2).replace(/0$/, "")}×`}
                expandLabel={t("content:audiobook.playbackSpeed")}
                collapseLabel={t("content:audiobook.playbackSpeed")}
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
              <button
                type="button"
                title={t("content:audiobook.chapters")}
                aria-label={t("content:audiobook.chapters")}
                onClick={() => setChaptersOpen(true)}
                className="rounded-full p-2 text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
              >
                <ListMusic className="h-5 w-5" />
              </button>
              <button
                type="button"
                title={t("podcast:player.closeMiniPlayer")}
                aria-label={t("podcast:player.closeMiniPlayer")}
                onClick={playback.stop}
                className="rounded-full p-2 text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
              >
                <X className="h-5 w-5" />
              </button>
            </>
          }
        />
      </div>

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
                onClick={() => setChaptersOpen(false)}
                className="rounded-lg p-2 hover:bg-surface-raisedHover"
              >
                <X className="h-5 w-5" />
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto pb-24">
              {[...book.chapters]
                .sort((left, right) => left.display_order - right.display_order)
                .map((item) => {
                  const downloaded = downloadedByTrack.has(item.track_id);
                  const task = tasks[item.track_id];
                  const pending =
                    task?.status === "preparing" ||
                    task?.status === "downloading";
                  const transcriptPending = [
                    "preparing",
                    "queued",
                    "generating",
                  ].includes(item.transcript_status);
                  return (
                    <div
                      key={item.track_id}
                      className={`grid gap-3 border-b border-border-subtle px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] ${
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
                        <span className="block truncate text-sm font-semibold">
                          {formatter.formatNumber(item.display_order + 1)} ·{" "}
                          {item.title}
                        </span>
                        <span className="mt-1 block text-xs text-text-muted">
                          {downloaded
                            ? t("content:audiobook.downloaded")
                            : t("content:audiobook.notDownloaded")}
                        </span>
                      </button>
                      <div className="flex items-center justify-end gap-2">
                        {isRss ? (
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
                              className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-border-default"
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
                          disabled={transcriptPending}
                          onClick={() => void openTranscript(item)}
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border-default px-3 text-sm font-semibold disabled:opacity-50"
                        >
                          {item.transcript_status === "ready" ? (
                            <Headphones className="h-4 w-4" />
                          ) : transcriptPending ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : item.transcript_status === "failed" ? (
                            <RefreshCw className="h-4 w-4" />
                          ) : (
                            <FileText className="h-4 w-4" />
                          )}
                          <span className="hidden sm:inline">
                            {item.transcript_status === "ready"
                              ? t("content:audiobook.intensiveListening")
                              : transcriptPending
                                ? t("content:audiobook.transcribing")
                                : item.transcript_status === "failed"
                                  ? t("content:audiobook.retryTranscript")
                                  : t("content:audiobook.generateTranscript")}
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })}
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
