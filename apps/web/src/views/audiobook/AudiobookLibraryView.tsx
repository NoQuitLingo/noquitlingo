/**
 * AudiobookLibraryView - List all available audiobooks
 */
import { useEffect, useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import {
  ChevronLeft,
  Book,
  Headphones,
  Loader2,
  Play,
  BookOpen,
  Heart,
  ListPlus,
} from "lucide-react";
import { apiGet } from "../../api/auth";
import { navigateBackOr } from "../../utils/navigation";
import EpisodeSwipeCard, {
  shouldShowSwipeHint,
  type SwipeAction,
} from "../../components/podcast/EpisodeSwipeCard";

interface AudiobookItem {
  id: string;
  title: string;
  author?: string;
  has_subtitles?: boolean;
  track_count?: number;
  transcript_status?: string;
  track_statuses?: Record<number, string>;
}

export default function AudiobookLibraryView() {
  const navigate = useNavigate();
  const [audiobooks, setAudiobooks] = useState<AudiobookItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Swipe state
  const [swipedBookId, setSwipedBookId] = useState<number | string | null>(
    null,
  );
  const [showSwipeHint, setShowSwipeHint] = useState(shouldShowSwipeHint);

  // Favorite state (simplified - just UI state for now)
  const [favoriteBookIds, setFavoriteBookIds] = useState<Set<string>>(
    new Set(),
  );

  useEffect(() => {
    const fetchAudiobooks = async () => {
      try {
        const data = await apiGet("/api/content/audiobook/");
        setAudiobooks(data);
      } catch (err: unknown) {
        if (err instanceof Error) {
          setError(err.message);
        } else {
          setError("Unknown error");
        }
      } finally {
        setIsLoading(false);
      }
    };

    fetchAudiobooks();
  }, []);

  return (
    <div className="min-h-screen bg-bg-base text-text-primary">
      {/* Header */}
      <header className="sticky top-0 z-50 flex h-14 items-center border-b border-border-default bg-bg-base/90 px-4 backdrop-blur-xl sm:h-16 sm:px-6">
        <button
          onClick={() => navigateBackOr(navigate)}
          className="flex items-center gap-1.5 sm:gap-2 text-text-muted hover:text-text-primary transition-colors group px-2 sm:px-3 py-1.5 rounded-lg hover:bg-bg-surface"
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
      <main className="max-w-4xl mx-auto p-4 sm:p-6">
        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 animate-spin text-accent-primary" />
          </div>
        ) : error ? (
          <div className="text-center py-20 text-text-muted px-4">
            <p className="text-base sm:text-lg mb-2">
              Failed to load audiobooks
            </p>
            <p className="text-sm">{error}</p>
          </div>
        ) : audiobooks.length === 0 ? (
          <div className="text-center py-20 text-text-muted px-4">
            <Book className="w-12 h-12 mx-auto mb-4 opacity-50" />
            <p className="text-base sm:text-lg mb-2">No audiobooks found</p>
            <p className="text-sm break-all">
              Add audiobooks to{" "}
              <code className="text-xs">resources/audiobooks/</code>
            </p>
          </div>
        ) : (
          <>
            {showSwipeHint && audiobooks.length > 0 && (
              <div className="sm:hidden flex items-center justify-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-text-muted bg-bg-surface border border-border rounded-xl px-3 py-2 mb-4">
                <ChevronLeft className="w-3.5 h-3.5" />
                Swipe left on a book for quick actions
              </div>
            )}
            <div className="grid gap-3 sm:gap-4">
              {audiobooks.map((book: AudiobookItem) => {
                const transcriptStatus = book.transcript_status || "none";
                const isTranscribed = transcriptStatus === "completed";

                const mobileActions: SwipeAction[] = [
                  {
                    icon: (
                      <Heart
                        className="w-4 h-4"
                        fill={
                          favoriteBookIds.has(book.id) ? "currentColor" : "none"
                        }
                      />
                    ),
                    onClick: () => {
                      setFavoriteBookIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(book.id)) {
                          next.delete(book.id);
                        } else {
                          next.add(book.id);
                        }
                        return next;
                      });
                    },
                    className: `${
                      favoriteBookIds.has(book.id)
                        ? "text-semantic-danger bg-semantic-danger/10 border-semantic-danger/25"
                        : "text-text-secondary bg-bg-elevated border-border"
                    } border`,
                    title: favoriteBookIds.has(book.id)
                      ? "Remove from favorites"
                      : "Add to favorites",
                  },
                  {
                    icon: <ListPlus className="w-4 h-4" />,
                    onClick: () => {
                      // TODO: Implement playlist
                    },
                    className:
                      "text-text-secondary bg-bg-elevated border-border border",
                    title: "Add to playlist",
                  },
                  {
                    icon: (
                      <BookOpen
                        className={`w-4 h-4 ${
                          !isTranscribed ? "text-semantic-warning" : ""
                        }`}
                      />
                    ),
                    onClick: () => navigate(`/audiobook/${book.id}`),
                    className: `${
                      isTranscribed
                        ? "text-accent-primary bg-accent-primary/10 border-accent-primary/25"
                        : "text-semantic-warning bg-semantic-warning/10 border-semantic-warning/25"
                    } border`,
                    title: isTranscribed
                      ? "Enter intensive listening"
                      : "No transcript - tap to play",
                  },
                  {
                    icon: <Play className="w-4 h-4" />,
                    onClick: () => navigate(`/audiobook/${book.id}`),
                    className:
                      "text-text-secondary bg-bg-elevated border-border border",
                    title: "Play audiobook",
                  },
                ];

                return (
                  <EpisodeSwipeCard
                    key={book.id}
                    episodeId={book.id}
                    actions={mobileActions}
                    expandedId={swipedBookId}
                    onExpandedChange={setSwipedBookId}
                    showSwipeHint={showSwipeHint}
                    swipeRailWidth={172}
                  >
                    <button
                      onClick={() => navigate(`/audiobook/${book.id}`)}
                      className="flex items-start gap-2.5 sm:gap-4 p-3 sm:p-4 rounded-xl bg-bg-surface/90 border border-border hover:border-accent-primary/50 hover:bg-accent-primary/5 transition-all text-left group w-full"
                    >
                      <div className="p-2.5 sm:p-3 rounded-lg bg-accent-primary/10 text-accent-primary group-hover:bg-accent-primary group-hover:text-text-inverse transition-colors shrink-0">
                        <Headphones className="w-5 h-5 sm:w-6 sm:h-6" />
                      </div>
                      <div className="flex-1 min-w-0 overflow-hidden">
                        <h3 className="font-semibold text-sm sm:text-base text-text-primary truncate">
                          {book.title}
                        </h3>
                        {book.author && (
                          <p className="text-xs sm:text-sm text-text-muted truncate mt-0.5">
                            by {book.author}
                          </p>
                        )}
                        {/* Tags on mobile - below title */}
                        <div className="flex flex-wrap gap-1.5 mt-2 sm:hidden">
                          {transcriptStatus === "completed" && (
                            <span className="px-2 py-0.5 text-[10px] bg-semantic-success/20 text-semantic-success rounded-full whitespace-nowrap">
                              Transcribed
                            </span>
                          )}
                          {(book.track_count ?? 0) > 1 && (
                            <span className="px-2 py-0.5 text-[10px] bg-semantic-info/20 text-semantic-info rounded-full whitespace-nowrap">
                              {book.track_count} tracks
                            </span>
                          )}
                        </div>
                      </div>
                      {/* Tags on desktop - right side */}
                      <div className="hidden sm:flex flex-row gap-2 shrink-0 items-start">
                        {transcriptStatus === "completed" && (
                          <span className="px-2 py-1 text-xs bg-semantic-success/20 text-semantic-success rounded-full whitespace-nowrap">
                            Transcribed
                          </span>
                        )}
                        {(book.track_count ?? 0) > 1 && (
                          <span className="px-2 py-1 text-xs bg-semantic-info/20 text-semantic-info rounded-full whitespace-nowrap">
                            {book.track_count} tracks
                          </span>
                        )}
                        {/* Desktop action buttons */}
                        <div className="flex items-center gap-1 ml-2">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setFavoriteBookIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(book.id)) {
                                  next.delete(book.id);
                                } else {
                                  next.add(book.id);
                                }
                                return next;
                              });
                            }}
                            className={`p-2 rounded-lg transition-colors ${
                              favoriteBookIds.has(book.id)
                                ? "text-semantic-danger hover:bg-semantic-danger/10"
                                : "text-text-muted hover:text-semantic-danger hover:bg-semantic-danger/10"
                            }`}
                            title={
                              favoriteBookIds.has(book.id)
                                ? "Remove from favorites"
                                : "Add to favorites"
                            }
                          >
                            <Heart
                              className="w-4 h-4"
                              fill={
                                favoriteBookIds.has(book.id)
                                  ? "currentColor"
                                  : "none"
                              }
                            />
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(`/audiobook/${book.id}`);
                            }}
                            className="p-2 text-text-muted hover:text-accent-primary hover:bg-accent-primary/10 rounded-lg transition-colors"
                            title="Play"
                          >
                            <Play className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </button>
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
