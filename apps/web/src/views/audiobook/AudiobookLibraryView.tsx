/**
 * AudiobookLibraryView - List all available audiobooks
 */
import { useEffect, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import { assertReadRefreshSucceeded } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  Book,
  Heart,
  Loader2,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";

import {
  buildAudiobookPlaybackPath,
  getAudiobookBookDetails,
  unsubscribeAudiobookFeed,
  type AudiobookLibraryItem,
} from "../../api/audiobook";
import AppTopNav from "../../components/layout/AppTopNav";
import { LibraryCategoryNav } from "../../components/library/LibraryCategoryNav";
import { BackIconButton, ConfirmDialog } from "../../components/ui";
import { useToast } from "../../components/ui/Toast";
import { useAudiobookPlayback } from "../../context/AudiobookPlaybackContext";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import { useOptionalWebContentUploads } from "../../features/content-upload/ContentUploadExperience";
import { loadAudiobookProgress } from "../../utils/audiobookProgressPersistence";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { navigateBackOr } from "../../utils/navigation";
import { CoverCard, titleGlyph, withTone } from "../navDashboard/coverCard";
import { coverOverlayActionMenuButtonClass } from "../shared/coverActionStyles";
import AudiobookAddDialog from "./AudiobookAddDialog";
import { useAudiobookLibraryReadModel } from "./useAudiobookLibraryReadModel";

export default function AudiobookLibraryView() {
  const model = useAudiobookLibraryReadModel();
  return <AudiobookLibraryContent key={model.data.scope} model={model} />;
}

function AudiobookLibraryContent({
  model,
}: {
  model: ReturnType<typeof useAudiobookLibraryReadModel>;
}) {
  const { formatter, t } = useI18n();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { data, actions } = model;
  const { books: audiobooks, isLoading, failure: error } = data;
  const { addToast } = useToast();
  const uploads = useOptionalWebContentUploads();
  const playback = useAudiobookPlayback();
  const addRequested = searchParams.get("add") === "1";
  const [refreshing, setRefreshing] = useState(false);
  const [addDialogOpen, setAddDialogOpen] = useState(addRequested);
  const [resolvingBookKey, setResolvingBookKey] = useState<string | null>(null);
  const [favoriteBookIds, setFavoriteBookIds] = useState<Set<string>>(
    new Set(),
  );
  const [openBookMenuKey, setOpenBookMenuKey] = useState<string | null>(null);
  const [unsubscribeTarget, setUnsubscribeTarget] =
    useState<AudiobookLibraryItem | null>(null);
  const [unsubscribing, setUnsubscribing] = useState(false);
  const refreshFlight = useRef<object | null>(null);
  const playIntent = useRef(0);

  useEffect(
    () => () => {
      refreshFlight.current = null;
      playIntent.current += 1;
    },
    [],
  );

  useEffect(() => {
    if (addRequested) setAddDialogOpen(true);
  }, [addRequested]);

  const refresh = async () => {
    if (refreshFlight.current) return;
    const flight = {};
    refreshFlight.current = flight;
    const isCurrent = authService.captureRuntimeGuard();
    setRefreshing(true);
    try {
      assertReadRefreshSucceeded(await actions.refresh());
    } catch {
      if (refreshFlight.current === flight && isCurrent()) {
        addToast(t("common:refreshFailures.library"), "info", 4500);
      }
    } finally {
      if (refreshFlight.current === flight) {
        refreshFlight.current = null;
        setRefreshing(false);
      }
    }
  };

  const closeAddDialog = () => {
    setAddDialogOpen(false);
    if (!addRequested) return;
    const next = new URLSearchParams(searchParams);
    next.delete("add");
    setSearchParams(next, { replace: true });
  };

  const toggleFavorite = (bookKey: string) => {
    setFavoriteBookIds((current) => {
      const next = new Set(current);
      if (next.has(bookKey)) next.delete(bookKey);
      else next.add(bookKey);
      return next;
    });
  };

  const confirmUnsubscribe = async () => {
    const target = unsubscribeTarget;
    if (!target?.feed_id || unsubscribing) return;
    const isCurrent = authService.captureRuntimeGuard();
    setUnsubscribing(true);
    try {
      await unsubscribeAudiobookFeed(target.feed_id);
      if (!isCurrent()) return;
      setUnsubscribeTarget(null);
      setOpenBookMenuKey(null);
      addToast(
        t("content:audiobook.unsubscribed", { title: target.title }),
        "success",
      );
      void refresh();
    } catch (unsubscribeError) {
      if (!isCurrent()) return;
      reportWebActionFailure(unsubscribeError, {
        operation: "audiobook.library.unsubscribe",
      });
      addToast(t("content:audiobook.unsubscribeFailed"), "error");
    } finally {
      if (isCurrent()) setUnsubscribing(false);
    }
  };

  const playBook = async (book: AudiobookLibraryItem) => {
    const contentOrigin = book.origin === "local" ? "local" : "remote";
    const isActive =
      playback.book?.id === book.id && playback.contentOrigin === contentOrigin;
    if (isActive) {
      playIntent.current += 1;
      setResolvingBookKey(null);
      if (playback.errorCode) await playback.retry();
      else playback.toggle();
      return;
    }

    const intent = ++playIntent.current;
    const runtimeIsCurrent = authService.captureRuntimeGuard();
    const ownerScope = authService.getSessionScope();
    setResolvingBookKey(book.catalog_key);
    try {
      const [details, progress] = await Promise.all([
        getAudiobookBookDetails(book.id, book.origin),
        ownerScope
          ? loadAudiobookProgress({
              ownerScope,
              bookId: book.id,
              origin: contentOrigin,
            })
          : Promise.resolve(null),
      ]);
      if (intent !== playIntent.current || !runtimeIsCurrent()) return;

      const chapter =
        details.chapters.find(
          (candidate) =>
            candidate.track_id === progress?.trackId &&
            candidate.availability === "available",
        ) ??
        [...details.chapters]
          .sort((left, right) => left.display_order - right.display_order)
          .find((candidate) => candidate.availability === "available");
      if (!chapter) {
        addToast(t("content:audiobook.openFailed"), "error");
        return;
      }

      await playback.playChapter(details, chapter, {
        contentOrigin,
        startPositionSeconds:
          progress?.trackId === chapter.track_id ? progress.positionSeconds : 0,
      });
    } catch (playError) {
      if (intent !== playIntent.current || !runtimeIsCurrent()) return;
      reportWebActionFailure(playError, {
        operation: "audiobook.library.play",
      });
      addToast(t("content:audiobook.playFailed"), "error");
    } finally {
      if (intent === playIntent.current) setResolvingBookKey(null);
    }
  };

  useDetailedActivitySource({
    ownerId: "web:audiobook-library",
    domain: "audiobook",
    activity: "browsing",
    title: t("content:audiobook.title"),
    data: {
      loading: isLoading,
      error: Boolean(error),
      bookCount: audiobooks.length,
      favoriteCount: favoriteBookIds.size,
      selectedBookId: playback.book?.id,
      books: audiobooks.slice(0, 12).map((book) => ({
        id: book.id,
        title: book.title,
        author: book.author,
        trackCount: book.track_count,
        transcriptStatus: book.transcript_status,
        availability: book.availability,
      })),
    },
  });

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas font-sans text-text-primary flex flex-col lg:bg-surface-desktopCanvas">
      <AppTopNav activeTab="library" />
      <LibraryCategoryNav activeCategory="audiobooks" />

      <div className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain pb-24 lg:pb-0">
        <main className="relative z-10 mx-auto w-full max-w-6xl px-5 pb-32 pt-8 lg:px-10">
          <header className="mb-8 flex items-start justify-between gap-4">
            <div className="grid min-w-0 grid-cols-[2.5rem_minmax(0,1fr)] items-start gap-3 sm:gap-4">
              <BackIconButton
                label={t("common:actions.back")}
                onClick={() => navigateBackOr(navigate)}
              />
              <h1 className="min-w-0 text-3xl font-bold tracking-tight text-text-primary lg:text-5xl">
                {t("content:audiobook.title")}
              </h1>
            </div>
            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              <button
                type="button"
                onClick={() => setAddDialogOpen(true)}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-action-primary-bg px-4 text-xs font-semibold text-action-primary-fg transition-colors hover:bg-action-primary-bgHover focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 sm:text-sm"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t("content:audiobook.addAudiobook")}
              </button>
              <button
                type="button"
                aria-label={t("common:actions.refresh")}
                disabled={refreshing}
                onClick={() => void refresh()}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
              </button>
            </div>
          </header>

          {isLoading ? (
            <div
              role="status"
              aria-label={t("common:status.loading")}
              className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5"
            >
              {Array.from({ length: 10 }, (_, index) => (
                <div key={index} className="animate-pulse">
                  <div className="aspect-[2/3] rounded-xl bg-surface-raised" />
                  <div className="mt-3 h-4 rounded bg-surface-raised" />
                  <div className="mt-2 h-3 w-2/3 rounded bg-surface-raised" />
                </div>
              ))}
            </div>
          ) : error && !data.hasContent ? (
            <div className="max-w-md rounded-2xl border border-border-default bg-surface-card/95 p-5 shadow-card backdrop-blur-xl">
              <h2 className="text-base font-semibold text-text-primary sm:text-lg">
                {t("content:audiobook.unavailable")}
              </h2>
              <p className="mt-1 text-sm text-text-muted">
                {t("content:audiobook.loadFailed")}
              </p>
              <button
                type="button"
                onClick={() => void refresh()}
                className="mt-4 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
              >
                {t("common:actions.retry")}
              </button>
            </div>
          ) : audiobooks.length === 0 ? (
            <div className="max-w-xl rounded-[2rem] border border-border bg-surface-card/95 p-6 shadow-card backdrop-blur-xl">
              <Book className="mb-4 h-10 w-10 text-text-muted" />
              <h2 className="text-base font-bold text-text-primary">
                {t("content:audiobook.empty")}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-text-muted">
                {t("sources:uploads.selection.audiobookFormats")}
              </p>
              <button
                type="button"
                onClick={() => setAddDialogOpen(true)}
                className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-full bg-action-primary-bg px-4 text-sm font-semibold text-action-primary-fg"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t("content:audiobook.addAudiobook")}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
              {audiobooks.map((book, index) => {
                const isTranscribed = book.transcript_status === "completed";
                const isLocal = book.availability.includes("local");
                const isRemote = book.availability.includes("remote");
                const availabilityLabel = t(
                  isLocal && isRemote
                    ? "content:audiobook.availability.both"
                    : isLocal
                      ? "content:audiobook.availability.local"
                      : "content:audiobook.availability.remote",
                );
                const contentOrigin =
                  book.origin === "local" ? "local" : "remote";
                const isCurrentBook =
                  playback.book?.id === book.id &&
                  playback.contentOrigin === contentOrigin;
                const isBookPlaying = isCurrentBook && playback.isPlaying;
                const isBookLoading =
                  resolvingBookKey === book.catalog_key ||
                  (isCurrentBook && playback.isLoading);
                const trackCount = book.track_count ?? 0;
                const trackCountLabel =
                  trackCount > 0
                    ? t("content:audiobook.trackCount", {
                        count: trackCount,
                        formattedCount: formatter.formatNumber(trackCount),
                      })
                    : undefined;
                const metadata = [
                  isTranscribed ? t("content:audiobook.transcribed") : null,
                  availabilityLabel,
                ]
                  .filter(Boolean)
                  .join(" · ");
                const playbackPath = buildAudiobookPlaybackPath(
                  book.id,
                  book.origin,
                );
                const coverItem = {
                  id: book.catalog_key,
                  sourceType: "audiobook",
                  title: book.title,
                  subtitle: book.author || availabilityLabel,
                  coverGlyph: titleGlyph(book.title),
                  coverTone: withTone(index),
                  coverImage: resolveListCoverImageUrl(book),
                };
                const favorite = favoriteBookIds.has(book.catalog_key);
                const canUnsubscribe =
                  book.source_kind === "rss" &&
                  book.subscribed !== false &&
                  typeof book.feed_id === "number";
                const menuOpen = openBookMenuKey === book.catalog_key;

                return (
                  <article
                    key={book.catalog_key}
                    className="group relative text-start"
                  >
                    <div className="relative">
                      <button
                        type="button"
                        disabled={isBookLoading}
                        onClick={() => {
                          setOpenBookMenuKey(null);
                          void playBook(book);
                        }}
                        aria-label={
                          isBookPlaying
                            ? t("content:audiobook.pauseAudiobook")
                            : t("content:audiobook.playA11y", {
                                availability: availabilityLabel,
                                title: book.title,
                              })
                        }
                        className="block w-full rounded-xl text-start focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 disabled:cursor-wait"
                      >
                        <CoverCard
                          item={coverItem}
                          imagePriority={index === 0 ? "high" : undefined}
                        />
                      </button>

                      {trackCountLabel ? (
                        <span className="pointer-events-none absolute bottom-3 start-3 z-10 rounded-full border border-border-default/70 bg-surface-canvas/90 px-2.5 py-1 text-[10px] font-semibold text-text-primary shadow-soft backdrop-blur-sm">
                          {trackCountLabel}
                        </span>
                      ) : null}

                      <span className="pointer-events-none absolute bottom-3 end-3 flex h-10 w-10 items-center justify-center rounded-full border border-border-default/70 bg-surface-canvas/90 text-text-primary shadow-float backdrop-blur-sm">
                        {isBookLoading ? (
                          <Loader2
                            className="h-4 w-4 animate-spin"
                            aria-hidden="true"
                          />
                        ) : isBookPlaying ? (
                          <Pause className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Play className="h-4 w-4" aria-hidden="true" />
                        )}
                      </span>

                      {canUnsubscribe ? (
                        menuOpen ? (
                          <div
                            role="menu"
                            className="absolute end-2 top-2 z-30 flex w-8 flex-col items-center gap-1 bg-transparent"
                          >
                            <button
                              type="button"
                              role="menuitem"
                              aria-label={t(
                                "content:audiobook.closeOptionsA11y",
                                { title: book.title },
                              )}
                              aria-expanded="true"
                              onClick={() => setOpenBookMenuKey(null)}
                              className={coverOverlayActionMenuButtonClass}
                            >
                              <MoreHorizontal
                                className="h-4 w-4"
                                aria-hidden="true"
                              />
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              aria-label={t(
                                favorite
                                  ? "content:audiobook.removeFavoriteA11y"
                                  : "content:audiobook.addFavoriteA11y",
                                { title: book.title },
                              )}
                              aria-pressed={favorite}
                              onClick={() => {
                                toggleFavorite(book.catalog_key);
                                setOpenBookMenuKey(null);
                              }}
                              className={`${coverOverlayActionMenuButtonClass} ${
                                favorite ? "text-status-error-fg" : ""
                              }`}
                            >
                              <Heart
                                className="h-3.5 w-3.5"
                                fill={favorite ? "currentColor" : "none"}
                                aria-hidden="true"
                              />
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              aria-label={t(
                                "content:audiobook.unsubscribeA11y",
                                { title: book.title },
                              )}
                              onClick={() => {
                                setOpenBookMenuKey(null);
                                setUnsubscribeTarget(book);
                              }}
                              className={`${coverOverlayActionMenuButtonClass} text-status-error-fg hover:text-status-error-fg`}
                            >
                              <Trash2
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            aria-label={t("content:audiobook.openOptionsA11y", {
                              title: book.title,
                            })}
                            aria-expanded="false"
                            aria-haspopup="menu"
                            onClick={() => setOpenBookMenuKey(book.catalog_key)}
                            className={`absolute end-2 top-2 z-20 ${coverOverlayActionMenuButtonClass}`}
                          >
                            <MoreHorizontal
                              className="h-4 w-4"
                              aria-hidden="true"
                            />
                          </button>
                        )
                      ) : (
                        <button
                          type="button"
                          aria-label={t(
                            favorite
                              ? "content:audiobook.removeFavoriteA11y"
                              : "content:audiobook.addFavoriteA11y",
                            { title: book.title },
                          )}
                          aria-pressed={favorite}
                          onClick={() => toggleFavorite(book.catalog_key)}
                          className={`absolute end-2 top-2 z-20 inline-flex h-9 w-9 items-center justify-center rounded-full border border-border-default/70 bg-surface-card/90 shadow-soft backdrop-blur-sm transition-colors ${
                            favorite
                              ? "text-status-error-fg"
                              : "text-text-muted hover:text-text-primary"
                          }`}
                        >
                          <Heart
                            className="h-4 w-4"
                            fill={favorite ? "currentColor" : "none"}
                            aria-hidden="true"
                          />
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => navigate(playbackPath)}
                      aria-label={t("content:audiobook.openA11y", {
                        availability: availabilityLabel,
                        title: book.title,
                      })}
                      className="mt-3 min-h-[72px] w-full rounded-lg text-start focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 sm:min-h-[64px]"
                    >
                      <h2 className="line-clamp-2 text-xs font-bold leading-snug text-text-primary sm:text-sm">
                        {book.title}
                      </h2>
                      {book.author ? (
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-text-secondary sm:text-xs">
                          {book.author}
                        </p>
                      ) : null}
                      <p className="mt-1 line-clamp-2 text-[11px] text-text-muted sm:line-clamp-1 sm:text-xs">
                        {metadata}
                      </p>
                    </button>
                  </article>
                );
              })}
            </div>
          )}
        </main>
      </div>

      <ConfirmDialog
        isOpen={unsubscribeTarget !== null}
        onClose={() => {
          if (!unsubscribing) setUnsubscribeTarget(null);
        }}
        onConfirm={confirmUnsubscribe}
        title={t("content:audiobook.unsubscribe")}
        message={
          <div className="space-y-2">
            <p className="font-semibold text-text-primary">
              {unsubscribeTarget?.title}
            </p>
            <p>{t("content:audiobook.unsubscribeRetainsDownloads")}</p>
          </div>
        }
        confirmText={t("content:audiobook.confirmUnsubscribe")}
        confirmVariant="danger"
        confirmDisabled={unsubscribing}
      />

      {addDialogOpen ? (
        <AudiobookAddDialog
          onAddFiles={uploads?.openFilePicker}
          onAddFolder={
            uploads?.canSelectFolders ? uploads.openFolderPicker : undefined
          }
          onClose={closeAddDialog}
          onSubscribed={() => {
            void refresh();
          }}
        />
      ) : null}
    </div>
  );
}
