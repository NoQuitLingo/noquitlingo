/**
 * AudiobookLibraryView - List all available audiobooks
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import {
  assertReadRefreshSucceeded,
  buildLibraryCatalogCollectionOptions,
  libraryCatalogItemMatchesCollection,
  matchesLibraryCatalogSearch,
  supportsLibraryCollectionOrganizer,
  useLibraryCollectionsReadModel,
  useLibraryEntryRemoval,
} from "@lumoralingo/shared";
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
import { useSearchParams } from "react-router-dom";

import { authFetch } from "../../api/auth";
import {
  normalizeAudiobookContentOrigin,
  unsubscribeAudiobookFeed,
  type AudiobookLibraryItem,
} from "../../api/audiobook";
import { LibraryCollectionFilter } from "../../components/library/LibraryCollectionFilter";
import { LibraryEntryRemovalDialog } from "../../components/library/LibraryEntryRemovalDialog";
import {
  LibraryHubContent,
  LibraryHubSearchInput,
  LibraryHubShell,
  LibraryHubToolbar,
} from "../../components/library/LibraryHubShell";
import {
  libraryHubPrimaryActionClass,
  libraryPortraitGridClass,
} from "../../components/library/libraryHubStyles";
import { ConfirmDialog } from "../../components/ui";
import { CoverRevealPlaceholder } from "../../components/ui/CoverRevealPlaceholder";
import { useToast } from "../../components/ui/Toast";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import { useOptionalWebContentUploads } from "../../features/content-upload/ContentUploadExperience";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { CoverCard, titleGlyph, withTone } from "../navDashboard/coverCard";
import { coverOverlayActionMenuButtonClass } from "../shared/coverActionStyles";
import { LibraryCollectionOrganizer } from "../sourceLibrary/LibraryCollectionOrganizer";
import AudiobookAddDialog from "./AudiobookAddDialog";
import { useAudiobookLibraryReadModel } from "./useAudiobookLibraryReadModel";
import { useStartAudiobookListening } from "./useStartAudiobookListening";

const AUDIOBOOK_COLLECTION_SOURCE_ID = "builtin:audiobook:local";

// Menu and playback controls can update without rebuilding the artwork subtree.
const AudiobookShelfCover = memo(function AudiobookShelfCover({
  book,
  index,
  availabilityLabel,
}: {
  book: AudiobookLibraryItem;
  index: number;
  availabilityLabel: string;
}) {
  return (
    <CoverCard
      item={{
        id: book.catalog_key,
        sourceType: "audiobook",
        title: book.title,
        subtitle: book.author || availabilityLabel,
        coverGlyph: titleGlyph(book.title),
        coverTone: withTone(index),
        coverImage: resolveListCoverImageUrl(book),
      }}
      imagePriority={index === 0 ? "high" : undefined}
      revealOnLoad
    />
  );
});

export default function AudiobookLibraryView() {
  const model = useAudiobookLibraryReadModel();
  return <AudiobookLibraryContent key={model.data.scope} model={model} />;
}

function AudiobookLibraryContent({
  model,
}: {
  model: ReturnType<typeof useAudiobookLibraryReadModel>;
}) {
  const { formatter, locale, t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const { data, actions } = model;
  const { books: audiobooks, isLoading, failure: error } = data;
  const collections = useLibraryCollectionsReadModel({
    cache: getWebClientCache(),
    request: authFetch,
    locale,
    sourceId: AUDIOBOOK_COLLECTION_SOURCE_ID,
    queryClient: getWebClientReadQueryClient(),
  });
  const { addToast } = useToast();
  const uploads = useOptionalWebContentUploads();
  const {
    playback,
    resolvingKey: resolvingBookKey,
    start: startAudiobook,
  } = useStartAudiobookListening();
  const addRequested = searchParams.get("add") === "1";
  const activeCollectionKey = searchParams.get("collection")?.trim() || null;
  const [librarySearchQuery, setLibrarySearchQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [addDialogOpen, setAddDialogOpen] = useState(addRequested);
  const [favoriteBookIds, setFavoriteBookIds] = useState<Set<string>>(
    new Set(),
  );
  const [openBookMenuKey, setOpenBookMenuKey] = useState<string | null>(null);
  const [unsubscribeTarget, setUnsubscribeTarget] =
    useState<AudiobookLibraryItem | null>(null);
  const [unsubscribing, setUnsubscribing] = useState(false);
  const removal = useLibraryEntryRemoval({
    cache: getWebClientCache(),
    onRemoved: (target) => {
      setOpenBookMenuKey(null);
      addToast(
        t("content:libraryRemoval.success", { title: target.title }),
        "success",
      );
    },
    onFailure: (error) => {
      reportWebActionFailure(error, { operation: "audiobook.library.remove" });
    },
  });
  const refreshFlight = useRef<object | null>(null);
  const handledResume = useRef<string | null>(null);
  const collectionSource = collections.data.source;
  const refreshCollections = collections.actions.refresh;
  const collectionOptions = useMemo(
    () => buildLibraryCatalogCollectionOptions(collectionSource),
    [collectionSource],
  );
  const activeCollection = activeCollectionKey
    ? (collectionOptions.find(
        (collection) => collection.key === activeCollectionKey,
      ) ?? null)
    : null;
  const collectionFilteredAudiobooks = useMemo(
    () =>
      activeCollection
        ? audiobooks.filter(
            (book) =>
              book.source_kind !== "rss" &&
              libraryCatalogItemMatchesCollection(book.id, activeCollection),
          )
        : audiobooks,
    [activeCollection, audiobooks],
  );
  const visibleAudiobooks = useMemo(
    () =>
      collectionFilteredAudiobooks.filter((book) =>
        matchesLibraryCatalogSearch({
          fields: [
            book.title,
            book.author,
            book.description,
            book.publisher,
            book.provenance_label,
            typeof book.narrator === "string" ? book.narrator : undefined,
          ],
          locale,
          query: librarySearchQuery,
        }),
      ),
    [collectionFilteredAudiobooks, librarySearchQuery, locale],
  );
  const pendingResults =
    visibleAudiobooks.length === 0 &&
    !data.isComplete &&
    !error &&
    (isLoading || data.isRefreshing);
  const resultsUnavailable =
    visibleAudiobooks.length === 0 && !data.isComplete && !pendingResults;
  const searchNoun = t("sources:library.searchNouns.audiobook");
  const activeItemCount = activeCollection?.count ?? audiobooks.length;
  const organizerSource =
    collectionSource &&
    supportsLibraryCollectionOrganizer(collectionSource) &&
    (collectionSource.item_count ?? collectionSource.items.length) > 0
      ? collectionSource
      : null;
  const setActiveCollection = useCallback(
    (collectionKey: string | null) => {
      const next = new URLSearchParams(searchParams);
      if (collectionKey) next.set("collection", collectionKey);
      else next.delete("collection");
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  useEffect(
    () => () => {
      refreshFlight.current = null;
      handledResume.current = null;
    },
    [],
  );

  useEffect(() => {
    const bookId = searchParams.get("resume");
    if (!bookId || handledResume.current === bookId) return;
    handledResume.current = bookId;
    const origin = normalizeAudiobookContentOrigin(searchParams.get("origin"));
    const next = new URLSearchParams(searchParams);
    next.delete("resume");
    next.delete("origin");
    setSearchParams(next, { replace: true });
    void startAudiobook({ bookId, origin, key: `resume:${bookId}` });
  }, [searchParams, setSearchParams, startAudiobook]);

  useEffect(() => {
    if (addRequested) setAddDialogOpen(true);
  }, [addRequested]);

  useEffect(() => {
    if (!activeCollectionKey || !collections.data.hasDirectory) return;
    if (
      !collectionOptions.some(
        (collection) => collection.key === activeCollectionKey,
      )
    )
      setActiveCollection(null);
  }, [
    activeCollectionKey,
    collectionOptions,
    collections.data.hasDirectory,
    setActiveCollection,
  ]);

  const handleCollectionsApplied = useCallback(
    async (message: string) => {
      setLibrarySearchQuery("");
      setActiveCollection(null);
      await refreshCollections();
      addToast(message, "success");
    },
    [addToast, refreshCollections, setActiveCollection],
  );

  const refresh = async () => {
    if (refreshFlight.current) return;
    const flight = {};
    refreshFlight.current = flight;
    const isCurrent = authService.captureRuntimeGuard();
    setRefreshing(true);
    try {
      assertReadRefreshSucceeded(
        await Promise.all([actions.refresh(), refreshCollections()]),
      );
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

  const playBook = (book: AudiobookLibraryItem) =>
    startAudiobook({
      bookId: book.id,
      origin: book.origin,
      key: book.catalog_key,
      toggleIfActive: true,
    });

  useDetailedActivitySource({
    ownerId: "web:audiobook-library",
    domain: "audiobook",
    activity: "browsing",
    title: t("content:audiobook.title"),
    data: {
      loading: isLoading,
      error: Boolean(error),
      bookCount: audiobooks.length,
      visibleBookCount: visibleAudiobooks.length,
      collectionKey: activeCollection?.key,
      collectionTitle: activeCollection?.label,
      query: librarySearchQuery.trim() || undefined,
      favoriteCount: favoriteBookIds.size,
      selectedBookId: playback.book?.id,
      books: visibleAudiobooks.slice(0, 12).map((book) => ({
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
    <LibraryHubShell activeCategory="audiobooks">
      <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-y-contain pb-24 lg:pb-0">
        <LibraryHubContent
          title={t("content:audiobook.title")}
          className="pb-32"
        >
          <LibraryHubToolbar
            summary={
              !data.isComplete && !activeCollection ? (
                <span
                  aria-hidden="true"
                  className="block h-4 w-28 rounded-full bg-surface-raised motion-safe:animate-pulse"
                />
              ) : (
                <p className="text-sm font-semibold text-text-secondary">
                  {t("sources:library.itemCount", {
                    count: activeItemCount,
                    formattedCount: formatter.formatNumber(activeItemCount),
                  })}
                </p>
              )
            }
            search={
              audiobooks.length > 0 || isLoading ? (
                <LibraryHubSearchInput
                  ariaLabel={t("sources:library.search.label", {
                    noun: searchNoun,
                  })}
                  clearLabel={t("sources:library.actions.clearSearch")}
                  clearTitle={t("sources:library.actions.clearSearchTitle")}
                  onChange={setLibrarySearchQuery}
                  placeholder={t("sources:library.search.placeholder", {
                    noun: searchNoun,
                  })}
                  value={librarySearchQuery}
                />
              ) : undefined
            }
            actions={
              <>
                <button
                  type="button"
                  aria-label={t("content:audiobook.addAudiobook")}
                  title={t("content:audiobook.addAudiobook")}
                  onClick={() => setAddDialogOpen(true)}
                  className={libraryHubPrimaryActionClass}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:block">
                    {t("common:actions.add")}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t("common:actions.refresh")}
                  title={t("common:actions.refresh")}
                  disabled={refreshing}
                  onClick={() => void refresh()}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-card text-text-muted shadow-soft transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
                    aria-hidden="true"
                  />
                </button>
              </>
            }
          />

          <LibraryCollectionFilter
            action={
              organizerSource ? (
                <LibraryCollectionOrganizer
                  source={organizerSource}
                  onApplied={handleCollectionsApplied}
                />
              ) : undefined
            }
            activeCollectionKey={activeCollectionKey}
            itemCount={data.isComplete ? audiobooks.length : null}
            onSelect={setActiveCollection}
            options={collectionOptions}
          />

          {isLoading || pendingResults ? (
            <div
              role="status"
              aria-label={t("common:status.loading")}
              className={libraryPortraitGridClass}
            >
              {Array.from({ length: 10 }, (_, index) => (
                <div key={index}>
                  <div className="relative aspect-[2/3] overflow-hidden rounded-xl bg-surface-raised">
                    <CoverRevealPlaceholder />
                  </div>
                  <div className="mt-3 h-4 animate-pulse rounded bg-surface-raised" />
                  <div className="mt-2 h-3 w-2/3 animate-pulse rounded bg-surface-raised" />
                </div>
              ))}
            </div>
          ) : (error && !data.hasContent) || resultsUnavailable ? (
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
          ) : visibleAudiobooks.length === 0 ? (
            <div className="max-w-xl rounded-[2rem] border border-border-default bg-surface-card/95 p-6 shadow-card backdrop-blur-xl">
              <Book className="mb-4 h-10 w-10 text-text-muted" />
              <h2 className="text-base font-bold text-text-primary">
                {t("sources:library.search.noneTitle", { noun: searchNoun })}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-text-muted">
                {t("sources:library.search.noneMessage")}
              </p>
              <button
                type="button"
                onClick={() => {
                  setLibrarySearchQuery("");
                  setActiveCollection(null);
                }}
                className="mt-4 inline-flex min-h-10 items-center rounded-full border border-border-default bg-surface-card px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-surface-raisedHover"
              >
                {t("sources:library.actions.showAll")}
              </button>
            </div>
          ) : (
            <div className={libraryPortraitGridClass}>
              {visibleAudiobooks.map((book, index) => {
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
                const favorite = favoriteBookIds.has(book.catalog_key);
                const canUnsubscribe =
                  book.source_kind === "rss" &&
                  book.subscribed !== false &&
                  typeof book.feed_id === "number";
                const removableItemId =
                  book.source_kind === "rss"
                    ? undefined
                    : data.removableLibraryEntryIds.get(book.catalog_key);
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
                        <AudiobookShelfCover
                          book={book}
                          index={index}
                          availabilityLabel={availabilityLabel}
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

                      {canUnsubscribe || removableItemId ? (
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
                                canUnsubscribe
                                  ? "content:audiobook.unsubscribeA11y"
                                  : "content:libraryRemoval.a11y",
                                { title: book.title },
                              )}
                              onClick={() => {
                                setOpenBookMenuKey(null);
                                if (canUnsubscribe) setUnsubscribeTarget(book);
                                else if (removableItemId)
                                  removal.actions.request({
                                    kind: "audiobook",
                                    itemId: removableItemId,
                                    title: book.title,
                                  });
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
                      onClick={() => void playBook(book)}
                      aria-label={t("content:audiobook.playA11y", {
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
        </LibraryHubContent>
      </div>

      <LibraryEntryRemovalDialog removal={removal} />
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
          onAddFiles={
            uploads ? () => uploads.openFilePicker("audiobook") : undefined
          }
          onAddFolder={
            uploads?.canSelectFolders ? uploads.openFolderPicker : undefined
          }
          onClose={closeAddDialog}
          onSubscribed={() => {
            void refresh();
          }}
        />
      ) : null}
    </LibraryHubShell>
  );
}
