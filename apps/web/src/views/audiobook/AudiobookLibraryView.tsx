/**
 * AudiobookLibraryView - List all available audiobooks
 */
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ChevronLeft,
  Book,
  Headphones,
  Loader2,
  Play,
  BookOpen,
  Heart,
  Cloud,
  HardDrive,
} from "lucide-react";
import {
  buildAudiobookPlaybackPath,
  listAudiobooks,
  type AudiobookLibraryItem,
} from "../../api/audiobook";
import { navigateBackOr } from "../../utils/navigation";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";
import EpisodeSwipeCard from "../../components/podcast/EpisodeSwipeCard";
import {
  shouldShowSwipeHint,
  type SwipeAction,
} from "../../components/podcast/episodeSwipeShared";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";

export default function AudiobookLibraryView() {
  const navigate = useNavigate();
  const [audiobooks, setAudiobooks] = useState<AudiobookLibraryItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);

  // Swipe state
  const [swipedBookId, setSwipedBookId] = useState<number | string | null>(
    null,
  );
  const [showSwipeHint] = useState(shouldShowSwipeHint);

  // Favorite state (simplified - just UI state for now)
  const [favoriteBookIds, setFavoriteBookIds] = useState<Set<string>>(
    new Set(),
  );

  useEffect(() => {
    let cancelled = false;

    const fetchAudiobooks = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const data = await listAudiobooks();
        if (!cancelled) setAudiobooks(data);
      } catch (err: unknown) {
        if (cancelled) return;
        const feedback = resolveWebActionFailure(
          err,
          {
            title: "Audiobooks unavailable",
            message: "We couldn't load your audiobooks. Try again.",
          },
          { operation: "audiobook.library.load" },
        );
        setError(feedback.message);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    void fetchAudiobooks();
    return () => {
      cancelled = true;
    };
  }, [reloadVersion]);

  useDetailedActivitySource({
    ownerId: "web:audiobook-library",
    domain: "audiobook",
    activity: "browsing",
    title: "Audiobooks",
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
          className="flex items-center gap-1.5 sm:gap-2 text-text-muted hover:text-text-primary transition-colors group px-2 sm:px-3 py-1.5 rounded-lg hover:bg-surface-card"
        >
          <ChevronLeft className="w-4 h-4 transition-transform group-hover:-translate-x-1" />
          <span className="text-xs font-bold uppercase tracking-widest">
            Home
          </span>
        </button>

        <h1 className="ml-3 sm:ml-6 text-base sm:text-lg font-bold tracking-tight">
          Audiobooks
        </h1>
      </header>

      {/* Content */}
      <main className="max-w-4xl mx-auto w-full flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 sm:p-6">
        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 animate-spin text-action-primary-bg" />
          </div>
        ) : error ? (
          <div className="px-4 py-20 text-center text-text-muted">
            <h2 className="mb-2 text-base font-semibold text-text-primary sm:text-lg">
              Audiobooks unavailable
            </h2>
            <p className="text-sm">{error}</p>
            <button
              type="button"
              onClick={() => setReloadVersion((version) => version + 1)}
              className="mt-5 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
            >
              Try again
            </button>
          </div>
        ) : audiobooks.length === 0 ? (
          <div className="px-4 py-20 text-center text-text-muted">
            <Book className="mx-auto mb-4 h-12 w-12 opacity-50" />
            <h2 className="mb-2 text-base font-semibold text-text-primary sm:text-lg">
              No audiobooks yet
            </h2>
            <p className="text-sm">
              Add an audiobook from Sources to start listening.
            </p>
            <button
              type="button"
              onClick={() => navigate("/sources")}
              className="mt-5 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
            >
              Open Sources
            </button>
          </div>
        ) : (
          <>
            {showSwipeHint && audiobooks.length > 0 && (
              <div className="sm:hidden flex items-center justify-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-text-muted bg-surface-card border border-border rounded-xl px-3 py-2 mb-4">
                <ChevronLeft className="w-3.5 h-3.5" />
                Swipe left on a book for quick actions
              </div>
            )}
            <div className="grid gap-3 sm:gap-4">
              {audiobooks.map((book) => {
                const transcriptStatus = book.transcript_status || "none";
                const isTranscribed = transcriptStatus === "completed";
                const isLocal = book.availability.includes("local");
                const isRemote = book.availability.includes("remote");
                const availabilityLabel =
                  isLocal && isRemote
                    ? "This computer + remote server"
                    : isLocal
                      ? "This computer"
                      : "Remote server";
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
                      ? "Remove from favorites"
                      : "Add to favorites",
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
                      ? "Enter intensive listening"
                      : "No transcript - tap to play",
                  },
                  {
                    icon: <Play className="w-4 h-4" />,
                    onClick: () => navigate(playbackPath),
                    className:
                      "text-text-secondary bg-surface-raised border-border border",
                    title: "Play audiobook",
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
                    <div className="group flex w-full items-start gap-2.5 rounded-xl border border-border bg-surface-card/90 p-3 text-left transition-all hover:border-action-primary-bg/50 hover:bg-action-primary-bg/5 sm:gap-4 sm:p-4">
                      <button
                        type="button"
                        onClick={() => navigate(playbackPath)}
                        aria-label={`Open ${availabilityLabel} audiobook ${book.title}`}
                        className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg sm:gap-4"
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
                              by {book.author}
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
                                Transcribed
                              </span>
                            )}
                            {(book.track_count ?? 0) > 1 && (
                              <span className="whitespace-nowrap rounded-full bg-status-info-fg/20 px-2 py-0.5 text-[10px] text-status-info-fg">
                                {book.track_count} tracks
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
                              Transcribed
                            </span>
                          )}
                          {(book.track_count ?? 0) > 1 && (
                            <span className="whitespace-nowrap rounded-full bg-status-info-fg/20 px-2 py-1 text-xs text-status-info-fg">
                              {book.track_count} tracks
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
                          aria-label={
                            favoriteBookIds.has(book.catalog_key)
                              ? `Remove ${book.title} from favorites`
                              : `Add ${book.title} to favorites`
                          }
                          className={`rounded-lg p-2 transition-colors ${
                            favoriteBookIds.has(book.catalog_key)
                              ? "text-status-error-fg hover:bg-status-error-fg/10"
                              : "text-text-muted hover:bg-status-error-fg/10 hover:text-status-error-fg"
                          }`}
                          title={
                            favoriteBookIds.has(book.catalog_key)
                              ? "Remove from favorites"
                              : "Add to favorites"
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
                          aria-label={`Play ${availabilityLabel} audiobook ${book.title}`}
                          className="rounded-lg p-2 text-text-muted transition-colors hover:bg-action-primary-bg/10 hover:text-action-primary-bg"
                          title="Play"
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
