/**
 * AudiobookLibraryView - List all available audiobooks
 */
import { useEffect, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import { assertReadRefreshSucceeded } from "@lumoralingo/shared";
import { useToast } from "../../components/ui/Toast";
import { useNavigate } from "react-router-dom";
import {
  Book,
  Headphones,
  Loader2,
  Play,
  BookOpen,
  Heart,
  Cloud,
  FileUp,
  FolderOpen,
  HardDrive,
  RefreshCw,
  Rss,
  Eye,
  X,
} from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import { BackChevronIcon } from "../../components/ui/DirectionalIcons";
import {
  buildAudiobookPlaybackPath,
  previewAudiobookFeed,
  subscribeAudiobookFeed,
  type RssAudiobookFeedPreview,
} from "../../api/audiobook";
import { navigateBackOr } from "../../utils/navigation";
import { useAudiobookLibraryReadModel } from "./useAudiobookLibraryReadModel";
import EpisodeSwipeCard from "../../components/podcast/EpisodeSwipeCard";
import {
  shouldShowSwipeHint,
  type SwipeAction,
} from "../../components/podcast/episodeSwipeShared";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import { useOptionalWebContentUploads } from "../../features/content-upload/ContentUploadExperience";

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
  const { data, actions } = model;
  const { books: audiobooks, isLoading, failure: error } = data;
  const { addToast } = useToast();
  const uploads = useOptionalWebContentUploads();
  const [refreshing, setRefreshing] = useState(false);
  const [showRssSubscription, setShowRssSubscription] = useState(false);
  const [feedUrl, setFeedUrl] = useState("");
  const [feedPreview, setFeedPreview] =
    useState<RssAudiobookFeedPreview | null>(null);
  const [feedOperation, setFeedOperation] = useState<
    "preview" | "subscribe" | null
  >(null);
  const [feedFailure, setFeedFailure] = useState(false);
  const refreshFlight = useRef<object | null>(null);
  useEffect(
    () => () => {
      refreshFlight.current = null;
    },
    [],
  );
  const refresh = async () => {
    if (refreshFlight.current) return;
    const flight = {};
    refreshFlight.current = flight;
    const isCurrent = authService.captureRuntimeGuard();
    setRefreshing(true);
    try {
      assertReadRefreshSucceeded(await actions.refresh());
    } catch {
      if (refreshFlight.current === flight && isCurrent())
        addToast(t("common:refreshFailures.library"), "info", 4500);
    } finally {
      if (refreshFlight.current === flight) {
        refreshFlight.current = null;
        setRefreshing(false);
      }
    }
  };

  // Swipe state
  const [swipedBookId, setSwipedBookId] = useState<number | string | null>(
    null,
  );
  const [showSwipeHint] = useState(shouldShowSwipeHint);

  // Favorite state (simplified - just UI state for now)
  const [favoriteBookIds, setFavoriteBookIds] = useState<Set<string>>(
    new Set(),
  );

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
      selectedBookId: swipedBookId === null ? undefined : String(swipedBookId),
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
    <div className="h-safe-viewport overflow-hidden bg-surface-canvas text-text-primary flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-50 flex h-14 items-center border-b border-border-default bg-surface-canvas/90 px-4 backdrop-blur-xl sm:h-16 sm:px-6">
        <button
          onClick={() => navigateBackOr(navigate)}
          className="flex items-center gap-1.5 sm:gap-2 text-text-muted hover:text-text-primary transition-colors group px-2 sm:px-3 py-1.5 rounded-lg hover:bg-surface-cardHover"
        >
          <BackChevronIcon className="w-4 h-4 transition-transform ltr:group-hover:-translate-x-1 rtl:group-hover:translate-x-1" />
          <span className="text-xs font-bold uppercase tracking-widest">
            {t("common:actions.back")}
          </span>
        </button>

        <h1 className="ms-3 sm:ms-6 text-base sm:text-lg font-bold tracking-tight">
          {t("content:audiobook.title")}
        </h1>
        <div className="ms-auto flex items-center gap-1 sm:gap-2">
          <button
            type="button"
            onClick={() => {
              setShowRssSubscription(true);
              setFeedFailure(false);
            }}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border-default px-2.5 text-xs font-semibold text-text-primary hover:bg-surface-cardHover sm:px-3"
          >
            <Rss className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">
              {t("content:audiobook.rss.subscribe")}
            </span>
          </button>
          <button
            type="button"
            title={t("sources:uploads.selection.audiobookFormats")}
            disabled={!uploads}
            onClick={() => uploads?.openFilePicker()}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border-default px-2.5 text-xs font-semibold text-text-primary hover:bg-surface-cardHover disabled:opacity-50 sm:px-3"
          >
            <FileUp className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">
              {t("content:audiobook.addFile")}
            </span>
          </button>
          {uploads?.canSelectFolders ? (
            <button
              type="button"
              onClick={() => uploads.openFolderPicker()}
              className="hidden min-h-9 items-center gap-1.5 rounded-lg border border-border-default px-3 text-xs font-semibold text-text-primary hover:bg-surface-cardHover sm:inline-flex"
            >
              <FolderOpen className="h-4 w-4" aria-hidden="true" />
              {t("content:audiobook.addFolder")}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={t("common:actions.refresh")}
            disabled={refreshing}
            onClick={() => void refresh()}
            className="rounded-lg p-3 text-text-muted hover:text-text-primary disabled:opacity-50"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Content */}
      <main className="max-w-4xl mx-auto w-full flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 sm:p-6">
        {showRssSubscription ? (
          <section className="mb-6 space-y-5 rounded-2xl border border-border-default bg-surface-card p-4 shadow-sm sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-text-primary">
                  {t("content:audiobook.rss.heading")}
                </h2>
                <p className="mt-1 text-sm text-text-secondary">
                  {t("content:audiobook.rss.description")}
                </p>
              </div>
              <button
                type="button"
                aria-label={t("common:actions.close")}
                onClick={() => setShowRssSubscription(false)}
                className="rounded-lg p-2 text-text-muted hover:bg-surface-cardHover hover:text-text-primary"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <form
              className="flex flex-col gap-3 sm:flex-row"
              onSubmit={(event) => {
                event.preventDefault();
                if (!feedUrl.trim() || feedOperation) return;
                setFeedOperation("preview");
                setFeedFailure(false);
                void previewAudiobookFeed(feedUrl.trim())
                  .then(setFeedPreview)
                  .catch(() => {
                    setFeedPreview(null);
                    setFeedFailure(true);
                  })
                  .finally(() => setFeedOperation(null));
              }}
            >
              <label className="min-w-0 flex-1 text-sm font-medium text-text-primary">
                {t("content:audiobook.rss.urlLabel")}
                <input
                  type="url"
                  required
                  value={feedUrl}
                  onChange={(event) => {
                    setFeedUrl(event.target.value);
                    setFeedPreview(null);
                    setFeedFailure(false);
                  }}
                  placeholder={t("content:audiobook.rss.urlPlaceholder")}
                  className="mt-2 min-h-11 w-full rounded-xl border border-border-default bg-surface-raised px-3 text-sm text-text-primary outline-none focus:border-action-primary-bg"
                />
              </label>
              <button
                type="submit"
                disabled={!feedUrl.trim() || Boolean(feedOperation)}
                className="mt-auto inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-action-primary-bg px-4 text-sm font-semibold text-text-inverse disabled:opacity-50"
              >
                {feedOperation === "preview" ? (
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
                {t("content:audiobook.rss.preview")}
              </button>
            </form>
            {feedFailure ? (
              <p role="alert" className="text-sm text-status-error-fg">
                {t("content:audiobook.rss.previewFailed")}
              </p>
            ) : null}
            {feedPreview ? (
              <div className="space-y-4 rounded-xl border border-border-default p-4">
                <div className="flex gap-4">
                  {feedPreview.cover_url ? (
                    <img
                      src={feedPreview.cover_url}
                      alt=""
                      className="h-24 w-24 shrink-0 rounded-lg border border-border-default object-cover"
                    />
                  ) : (
                    <div className="flex h-24 w-24 shrink-0 items-center justify-center rounded-lg bg-action-primary-bg/10 text-action-primary-bg">
                      <Book className="h-8 w-8" aria-hidden="true" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <h3 className="truncate font-semibold text-text-primary">
                      {feedPreview.title}
                    </h3>
                    {feedPreview.author ? (
                      <p className="mt-1 truncate text-sm text-text-secondary">
                        {feedPreview.author}
                      </p>
                    ) : null}
                    <p className="mt-2 text-sm text-text-muted">
                      {t("content:audiobook.rss.chapterCount", {
                        count: feedPreview.chapter_count,
                        formattedCount: formatter.formatNumber(
                          feedPreview.chapter_count,
                        ),
                      })}
                    </p>
                  </div>
                </div>
                <ol className="max-h-48 space-y-1 overflow-y-auto rounded-lg bg-surface-raised p-3 text-sm text-text-secondary">
                  {feedPreview.chapters.slice(0, 12).map((chapter) => (
                    <li key={chapter.preview_id} className="truncate">
                      {formatter.formatNumber(chapter.display_order + 1)}.{" "}
                      {chapter.title}
                    </li>
                  ))}
                </ol>
                <p className="text-xs text-text-muted">
                  {t("content:audiobook.rss.noAutomaticDownload")}
                </p>
                <button
                  type="button"
                  disabled={Boolean(feedOperation)}
                  onClick={() => {
                    setFeedOperation("subscribe");
                    setFeedFailure(false);
                    void subscribeAudiobookFeed(feedUrl.trim(), feedPreview)
                      .then(async (result) => {
                        await actions.refresh();
                        navigate(
                          buildAudiobookPlaybackPath(result.book.id, "remote"),
                        );
                      })
                      .catch((cause: unknown) => {
                        const changed =
                          cause &&
                          typeof cause === "object" &&
                          "status" in cause &&
                          cause.status === 409;
                        if (changed) setFeedPreview(null);
                        setFeedFailure(true);
                      })
                      .finally(() => setFeedOperation(null));
                  }}
                  className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-action-primary-bg px-4 text-sm font-semibold text-text-inverse disabled:opacity-50"
                >
                  {feedOperation === "subscribe" ? (
                    <Loader2
                      className="h-4 w-4 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Rss className="h-4 w-4" aria-hidden="true" />
                  )}
                  {t("content:audiobook.rss.confirmSubscribe")}
                </button>
              </div>
            ) : null}
          </section>
        ) : null}
        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 animate-spin text-action-primary-bg" />
          </div>
        ) : error && !data.hasContent ? (
          <div className="px-4 py-20 text-center text-text-muted">
            <h2 className="mb-2 text-base font-semibold text-text-primary sm:text-lg">
              {t("content:audiobook.unavailable")}
            </h2>
            <p className="text-sm">{t("content:audiobook.loadFailed")}</p>
            <button
              type="button"
              onClick={() => void actions.refresh()}
              className="mt-5 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
            >
              {t("common:actions.retry")}
            </button>
          </div>
        ) : audiobooks.length === 0 ? (
          <div className="px-4 py-20 text-center text-text-muted">
            <Book className="mx-auto mb-4 h-12 w-12 opacity-50" />
            <h2 className="mb-2 text-base font-semibold text-text-primary sm:text-lg">
              {t("content:audiobook.empty")}
            </h2>
            <p className="text-sm">{t("content:audiobook.emptyHint")}</p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                title={t("sources:uploads.selection.audiobookFormats")}
                disabled={!uploads}
                onClick={() => uploads?.openFilePicker()}
                className="rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse disabled:opacity-50"
              >
                {t("content:audiobook.addFile")}
              </button>
              {uploads?.canSelectFolders ? (
                <button
                  type="button"
                  onClick={() => uploads.openFolderPicker()}
                  className="rounded-full border border-border-default px-4 py-2 text-sm font-semibold text-text-primary"
                >
                  {t("content:audiobook.addFolder")}
                </button>
              ) : null}
            </div>
            <p className="mt-3 text-xs text-text-muted">
              {t("sources:uploads.selection.audiobookFormats")}
            </p>
          </div>
        ) : (
          <>
            {showSwipeHint && audiobooks.length > 0 && (
              <div className="sm:hidden flex items-center justify-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-text-muted bg-surface-card border border-border rounded-xl px-3 py-2 mb-4">
                <BackChevronIcon className="w-3.5 h-3.5" />
                {t("content:audiobook.swipeHint")}
              </div>
            )}
            <div className="grid gap-3 sm:gap-4">
              {audiobooks.map((book) => {
                const transcriptStatus = book.transcript_status || "none";
                const isTranscribed = transcriptStatus === "completed";
                const isLocal = book.availability.includes("local");
                const isRemote = book.availability.includes("remote");
                const availabilityLabel = t(
                  isLocal && isRemote
                    ? "content:audiobook.availability.both"
                    : isLocal
                      ? "content:audiobook.availability.local"
                      : "content:audiobook.availability.remote",
                );
                const playbackPath = buildAudiobookPlaybackPath(
                  book.id,
                  book.origin,
                );

                const mobileActions: SwipeAction[] = [
                  {
                    icon: (
                      <Heart
                        className="w-4 h-4"
                        fill={
                          favoriteBookIds.has(book.catalog_key)
                            ? "currentColor"
                            : "none"
                        }
                      />
                    ),
                    onClick: () => {
                      setFavoriteBookIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(book.catalog_key)) {
                          next.delete(book.catalog_key);
                        } else {
                          next.add(book.catalog_key);
                        }
                        return next;
                      });
                    },
                    className: `${
                      favoriteBookIds.has(book.catalog_key)
                        ? "text-status-error-fg bg-status-error-fg/10 border-status-error-fg/25"
                        : "text-text-secondary bg-surface-raised border-border"
                    } border`,
                    title: favoriteBookIds.has(book.catalog_key)
                      ? t("content:audiobook.removeFavorite")
                      : t("content:audiobook.addFavorite"),
                  },
                  {
                    icon: (
                      <BookOpen
                        className={`w-4 h-4 ${
                          !isTranscribed ? "text-status-warning-fg" : ""
                        }`}
                      />
                    ),
                    onClick: () => navigate(playbackPath),
                    className: `${
                      isTranscribed
                        ? "text-action-primary-bg bg-action-primary-bg/10 border-action-primary-bg/25"
                        : "text-status-warning-fg bg-status-warning-fg/10 border-status-warning-fg/25"
                    } border`,
                    title: isTranscribed
                      ? t("content:audiobook.intensiveListening")
                      : t("content:audiobook.noTranscriptPlay"),
                  },
                  {
                    icon: <Play className="w-4 h-4" />,
                    onClick: () => navigate(playbackPath),
                    className:
                      "text-text-secondary bg-surface-raised border-border border",
                    title: t("content:audiobook.playAudiobook"),
                  },
                ];

                return (
                  <EpisodeSwipeCard
                    key={book.catalog_key}
                    episodeId={book.catalog_key}
                    actions={mobileActions}
                    expandedId={swipedBookId}
                    onExpandedChange={setSwipedBookId}
                    showSwipeHint={showSwipeHint}
                    swipeRailWidth={172}
                  >
                    <div className="group flex w-full items-start gap-2.5 rounded-xl border border-border bg-surface-card/90 p-3 text-start transition-all hover:border-action-primary-bg/50 hover:bg-action-primary-bg/5 sm:gap-4 sm:p-4">
                      <button
                        type="button"
                        onClick={() => navigate(playbackPath)}
                        aria-label={t("content:audiobook.openA11y", {
                          availability: availabilityLabel,
                          title: book.title,
                        })}
                        className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg sm:gap-4"
                      >
                        <div className="shrink-0 rounded-lg bg-action-primary-bg/10 p-2.5 text-action-primary-bg transition-colors group-hover:bg-action-primary-bg group-hover:text-text-inverse sm:p-3">
                          <Headphones className="h-5 w-5 sm:h-6 sm:w-6" />
                        </div>
                        <div className="min-w-0 flex-1 overflow-hidden">
                          <h3 className="truncate text-sm font-semibold text-text-primary sm:text-base">
                            {book.title}
                          </h3>
                          {book.author && (
                            <p className="mt-0.5 truncate text-xs text-text-muted sm:text-sm">
                              {t("content:audiobook.byAuthor", {
                                author: book.author,
                              })}
                            </p>
                          )}
                          {/* Tags on mobile - below title */}
                          <div className="mt-2 flex flex-wrap gap-1.5 sm:hidden">
                            <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-surface-raised px-2 py-0.5 text-[10px] text-text-secondary">
                              {isLocal ? (
                                <HardDrive className="h-2.5 w-2.5" />
                              ) : (
                                <Cloud className="h-2.5 w-2.5" />
                              )}
                              {availabilityLabel}
                            </span>
                            {transcriptStatus === "completed" && (
                              <span className="whitespace-nowrap rounded-full bg-status-success-fg/20 px-2 py-0.5 text-[10px] text-status-success-fg">
                                {t("content:audiobook.transcribed")}
                              </span>
                            )}
                            {(book.track_count ?? 0) > 1 && (
                              <span className="whitespace-nowrap rounded-full bg-status-info-fg/20 px-2 py-0.5 text-[10px] text-status-info-fg">
                                {t("content:audiobook.trackCount", {
                                  count: book.track_count,
                                  formattedCount: formatter.formatNumber(
                                    book.track_count ?? 0,
                                  ),
                                })}
                              </span>
                            )}
                          </div>
                        </div>
                        {/* Tags on desktop - right side */}
                        <div className="hidden shrink-0 flex-row items-start gap-2 sm:flex">
                          <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-surface-raised px-2 py-1 text-xs text-text-secondary">
                            {isLocal ? (
                              <HardDrive className="h-3 w-3" />
                            ) : (
                              <Cloud className="h-3 w-3" />
                            )}
                            {availabilityLabel}
                          </span>
                          {transcriptStatus === "completed" && (
                            <span className="whitespace-nowrap rounded-full bg-status-success-fg/20 px-2 py-1 text-xs text-status-success-fg">
                              {t("content:audiobook.transcribed")}
                            </span>
                          )}
                          {(book.track_count ?? 0) > 1 && (
                            <span className="whitespace-nowrap rounded-full bg-status-info-fg/20 px-2 py-1 text-xs text-status-info-fg">
                              {t("content:audiobook.trackCount", {
                                count: book.track_count,
                                formattedCount: formatter.formatNumber(
                                  book.track_count ?? 0,
                                ),
                              })}
                            </span>
                          )}
                        </div>
                      </button>

                      {/* Desktop action buttons are siblings of the primary action. */}
                      <div className="hidden shrink-0 items-center gap-1 sm:flex">
                        <button
                          type="button"
                          onClick={() => {
                            setFavoriteBookIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(book.catalog_key)) {
                                next.delete(book.catalog_key);
                              } else {
                                next.add(book.catalog_key);
                              }
                              return next;
                            });
                          }}
                          aria-label={t(
                            favoriteBookIds.has(book.catalog_key)
                              ? "content:audiobook.removeFavoriteA11y"
                              : "content:audiobook.addFavoriteA11y",
                            { title: book.title },
                          )}
                          className={`rounded-lg p-2 transition-colors ${
                            favoriteBookIds.has(book.catalog_key)
                              ? "text-status-error-fg hover:bg-status-error-fg/10"
                              : "text-text-muted hover:bg-status-error-fg/10 hover:text-status-error-fg"
                          }`}
                          title={
                            favoriteBookIds.has(book.catalog_key)
                              ? t("content:audiobook.removeFavorite")
                              : t("content:audiobook.addFavorite")
                          }
                        >
                          <Heart
                            className="h-4 w-4"
                            fill={
                              favoriteBookIds.has(book.catalog_key)
                                ? "currentColor"
                                : "none"
                            }
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => navigate(playbackPath)}
                          aria-label={t("content:audiobook.playA11y", {
                            availability: availabilityLabel,
                            title: book.title,
                          })}
                          className="rounded-lg p-2 text-text-muted transition-colors hover:bg-action-primary-bg/10 hover:text-action-primary-bg"
                          title={t("content:audiobook.play")}
                        >
                          <Play className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  </EpisodeSwipeCard>
                );
              })}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
