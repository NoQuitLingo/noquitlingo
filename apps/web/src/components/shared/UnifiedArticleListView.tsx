import type { ComponentType, ChangeEvent } from "react";
import { useNavigate } from "react-router-dom";
import { groupEpubUnitsByToc } from "@lumoralingo/shared";
import type { EpubTocItem } from "@lumoralingo/shared";
import {
  BookOpen,
  ChevronLeft,
  Loader2,
  Check,
  Clock,
  Zap,
  ChevronDown,
  Search,
  X,
  Sparkles,
  Upload,
} from "lucide-react";
import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useToast } from "../ui";
import RecommendModal from "../reading/RecommendModal"; // Assuming we keep RecommendModal where it is or move it too
import { calculateScore } from "../reading/recommendUtils";
import { usePodcast } from "../../context/PodcastContext"; // Import Podcast Context
import { navigateBackOr } from "../../utils/navigation";
import {
  getUnifiedArticleActivityTimestamp,
  getUnifiedArticleProgressLabel,
} from "./articleMetricLabel";

type ArticleStatus = "completed" | "in_progress" | "not_started";

interface StudyProgress {
  studied_count: number;
  total: number;
}

interface ReadingProgress {
  anchor?: { kind: "sentence" | "page"; index: number } | null;
  current_index: number;
  total: number;
  updated_at?: string | null;
}

interface ArticleItem {
  source_id: string;
  index?: number;
  title: string;
  preview?: string;
  status?: ArticleStatus;
  sentence_count?: number;
  word_count?: number;
  progress_total?: number;
  study_progress?: StudyProgress;
  reading_progress?: ReadingProgress;
  content_progress?: ReadingProgress;
  content_profile?: string;
  progress_unit?: string;
  _score?: number;
}

interface BookItem {
  filename?: string;
  id?: string;
  title: string;
  size_bytes: number;
}

interface RecommendPrefs {
  topics: string[];
  customKeywords: string;
}

interface PodcastContextState {
  currentEpisode: unknown;
}

interface UnifiedArticleListViewProps {
  articles: ArticleItem[];
  toc?: EpubTocItem[];
  totalArticleCount?: number;
  books?: BookItem[];
  selectedBookId?: string;
  onBookSelect: (bookId: string) => void;
  onArticleSelect: (sourceId: string) => void;
  onArticleMarkRead?: (article: ArticleItem) => void | Promise<void>;
  onImportLocalText?: () => void | Promise<void>;
  markingReadSourceIds?: Set<string>;
  onLoadMore?: () => void;
  onBack?: () => void;
  isLoading?: boolean;
  isLoadingMore?: boolean;
  isImportingLocalText?: boolean;
  hasMore?: boolean;
  title?: string;
  icon?: ComponentType<{ size?: number; className?: string }>;
  showSearch?: boolean;
  showRecommend?: boolean;
  showStats?: boolean;
}

/**
 * Get status styling based on article status
 */
const getStatusConfig = (status?: ArticleStatus) => {
  switch (status) {
    case "completed":
      return {
        borderClass: "border-action-primary-bg/50",
        badgeClass:
          "bg-action-primary-bg/10 text-action-primary-bg border-action-primary-bg/30",
        badgeText: "COMPLETED",
        Icon: Check,
        iconClass: "text-action-primary-bg",
      };
    case "in_progress":
      return {
        borderClass: "border-status-warning-fg/40",
        badgeClass:
          "bg-status-warning-fg/10 text-status-warning-fg border-status-warning-fg/30",
        badgeText: "IN PROGRESS",
        Icon: Clock,
        iconClass: "text-status-warning-fg",
      };
    default: // 'not_started' or undefined
      return {
        borderClass: "border-border",
        badgeClass: null,
        badgeText: null,
        Icon: null,
        iconClass: null,
      };
  }
};

/**
 * Unified Article List View
 * Shared between Reading Mode and Sentence Study
 */
const UnifiedArticleListView = ({
  // Data
  articles,
  toc = [],
  totalArticleCount,
  books = [],
  selectedBookId, // Can be filename or ID

  // Actions
  onBookSelect,
  onArticleSelect,
  onArticleMarkRead,
  onImportLocalText,
  markingReadSourceIds,
  onLoadMore,
  onBack, // Optional custom back handler

  // Status
  isLoading,
  isLoadingMore = false,
  isImportingLocalText = false,
  hasMore = false,

  // Configuration
  title = "Reading Mode",
  icon: TitleIcon = BookOpen,
  showSearch = true,
  showRecommend = true,
  showStats = true,
}: UnifiedArticleListViewProps) => {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const { currentEpisode } = usePodcast() as PodcastContextState; // Get current episode state
  const contentScrollRef = useRef<HTMLElement | null>(null);
  const [isBookMenuOpen, setIsBookMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // Recommendation state
  const [isRecommendModalOpen, setIsRecommendModalOpen] = useState(false);
  const [recommendPrefs, setRecommendPrefs] = useState<RecommendPrefs | null>(
    null,
  );
  const [animateList, setAnimateList] = useState(false);

  // Scroll to top on mount
  useEffect(() => {
    contentScrollRef.current?.scrollTo({ top: 0, left: 0, behavior: "auto" });
    window.scrollTo(0, 0);
  }, []);

  // Find current book
  const currentBook = books.find(
    (b) => b.filename === selectedBookId || b.id === selectedBookId,
  );
  const currentBookTitle = currentBook ? currentBook.title : "Library";
  const displayedArticleTotal =
    typeof totalArticleCount === "number" && totalArticleCount > articles.length
      ? totalArticleCount
      : articles.length;
  const articleCountLabel =
    displayedArticleTotal > articles.length
      ? `${articles.length}/${displayedArticleTotal}`
      : String(articles.length);

  // Calculate scores and sort articles
  const { rankedArticles, bestMatchSourceId } = useMemo(() => {
    if (
      !showRecommend ||
      !recommendPrefs ||
      (!recommendPrefs.topics.length && !recommendPrefs.customKeywords.trim())
    ) {
      // No preferences set, return original order
      return {
        rankedArticles: articles,
        bestMatchSourceId: null,
      };
    }

    // Calculate scores for all articles
    const scored = articles.map((article) => ({
      ...article,
      _score: calculateScore(
        article,
        recommendPrefs.topics,
        recommendPrefs.customKeywords,
      ),
    }));

    // Sort by score descending
    const sorted = [...scored].sort((a, b) => b._score - a._score);

    // Find best match (highest positive score)
    const topArticle = sorted[0];
    const bestMatch =
      topArticle && topArticle._score > 0 ? topArticle.source_id : null;

    return {
      rankedArticles: sorted,
      bestMatchSourceId: bestMatch,
    };
  }, [articles, recommendPrefs, showRecommend]);

  // Filter articles based on search query
  const filteredArticles = useMemo(() => {
    return rankedArticles.filter((article) => {
      if (!searchQuery) return true;
      return article.title.toLowerCase().includes(searchQuery.toLowerCase());
    });
  }, [rankedArticles, searchQuery]);

  // Separate completed and non-completed articles
  const completedArticles = filteredArticles.filter(
    (a) => a.status === "completed",
  );
  const nonCompletedArticles = filteredArticles.filter(
    (a) => a.status !== "completed",
  );
  const tocArticleGroups = useMemo(() => {
    if (!Array.isArray(toc) || toc.length === 0) return [];
    return groupEpubUnitsByToc(toc, filteredArticles);
  }, [filteredArticles, toc]);
  const shouldGroupByToc = filteredArticles.length > 0 && tocArticleGroups.length > 0;
  const [now] = useState(() => Date.now());

  // Handle apply preferences
  const handleApplyPrefs = useCallback(
    (prefs: RecommendPrefs) => {
      setRecommendPrefs(prefs);

      // Trigger animation
      setAnimateList(true);
      setTimeout(() => setAnimateList(false), 500);

      // Calculate match count for toast
      const hasPrefs = prefs.topics.length > 0 || prefs.customKeywords.trim();
      if (hasPrefs) {
        const scored = articles.map((article) => ({
          ...article,
          _score: calculateScore(article, prefs.topics, prefs.customKeywords),
        }));
        const matches = scored.filter((a) => a._score > 0).length;

        if (matches > 0) {
          addToast(
            `Found ${matches} articles matching your interests`,
            "success",
          );
        } else {
          addToast("No exact matches found. Showing all articles.", "info");
        }
      } else {
        addToast("Preferences cleared. Showing default order.", "info");
      }
    },
    [addToast, articles],
  );

  const handleBackClick = () => {
    if (onBack) {
      onBack();
    } else {
      navigateBackOr(navigate);
    }
  };

  const renderArticleCard = (article: ArticleItem, idx: number) => {
    const statusConfig = getStatusConfig(article.status);
    // Calculate display index based on original full list to keep numbering consistent
    const originalIndex = articles.indexOf(article);
    const displayIdx = originalIndex + 1;
    const explicitIndex = Number(article.index);
    const unitNumber = Number.isFinite(explicitIndex)
      ? Math.max(0, explicitIndex) + 1
      : displayIdx;

    // Check if this is the best match
    const isBestMatch = article.source_id === bestMatchSourceId;
    const canShowMarkRead = Boolean(onArticleMarkRead);
    const isCompleted = article.status === "completed";
    const isMarkingRead = Boolean(markingReadSourceIds?.has(article.source_id));

    // Check if recently accessed (within 24 hours)
    const lastActivity = getUnifiedArticleActivityTimestamp(article);
    const isRecent = lastActivity > now - 24 * 60 * 60 * 1000;
    const progressLabel = getUnifiedArticleProgressLabel(article);

    return (
      <div
        key={article.source_id}
        className={`group relative h-full ${animateList ? "animate-in fade-in slide-in-from-bottom-2 duration-300" : ""}`}
        style={{ animationDelay: animateList ? `${idx * 30}ms` : "0ms" }}
      >
        <button
          onClick={() => onArticleSelect(article.source_id)}
          className={`relative flex h-full w-full flex-col items-start overflow-hidden rounded-2xl border bg-surface-card/85 p-4 text-left backdrop-blur-sm transition-all duration-500 hover:-translate-y-1 hover:border-action-primary-bg/50 hover:shadow-[0_10px_40px_-10px_rgba(var(--color-action-primary-bg-rgb),0.1)] md:p-8 ${isBestMatch ? "border-status-warning-fg/50 ring-2 ring-status-warning-fg/20" : statusConfig.borderClass}`}
        >
          {/* BEST MATCH Ribbon */}
          {isBestMatch && (
            <div className="absolute -top-1 -left-1 z-20">
              <div className="relative">
                <div className="bg-gradient-to-r from-status-warning-fg to-status-warning-fg/70 text-text-primary text-[9px] font-bold uppercase tracking-wider px-3 py-1.5 rounded-br-lg rounded-tl-lg shadow-lg flex items-center gap-1">
                  <Sparkles size={10} />
                  BEST MATCH
                </div>
                {/* Ribbon fold effect */}
                <div className="absolute -bottom-1 left-0 w-2 h-2 bg-status-warning-fg/70 clip-fold" />
              </div>
            </div>
          )}

          {/* Background Gradient */}
          <div className="absolute inset-0 bg-gradient-to-br from-surface-raised/80 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-500 pointer-events-none" />

          {/* Corner Index + Status Icon */}
          <div
            className={`absolute right-0 p-3 md:p-4 flex items-center gap-2 ${canShowMarkRead ? "top-10" : "top-0"}`}
          >
            {statusConfig.Icon && (
              <statusConfig.Icon size={14} className={statusConfig.iconClass} />
            )}
            <span className="opacity-30 text-[10px] font-mono text-text-muted group-hover:text-action-primary-bg transition-colors">
              {String(unitNumber).padStart(2, "0")}
            </span>
          </div>

          <div className="relative z-10 flex items-center gap-2 mb-3 md:mb-6 w-full pr-20">
            <span className="px-2 py-1 bg-surface-raised text-action-primary-bg text-[10px] font-bold uppercase tracking-wider border border-border group-hover:border-action-primary-bg/50 rounded transition-colors">
              Unit {String(unitNumber).padStart(2, "0")}
            </span>
            {/* Status Badge */}
            {statusConfig.badgeText && (
              <span
                className={`px-2 py-1 text-[9px] font-bold uppercase tracking-wider border rounded ${statusConfig.badgeClass}`}
              >
                {statusConfig.badgeText}
              </span>
            )}
            {/* Recent Badge */}
            {isRecent && (
              <span className="px-2 py-1 text-[9px] font-bold uppercase tracking-wider border rounded bg-status-warning-fg/10 text-status-warning-fg border-status-warning-fg/30 flex items-center gap-1">
                <Zap size={8} /> RECENT
              </span>
            )}
          </div>

          <h3 className="relative z-10 text-lg md:text-2xl font-serif font-bold text-text-primary group-hover:text-action-primary-bg transition-colors mb-2 md:mb-4 line-clamp-2 md:line-clamp-3 leading-tight md:min-h-[3rem]">
            {article.title}
          </h3>

          <p className="relative z-10 text-xs md:text-sm text-text-secondary line-clamp-2 md:line-clamp-3 leading-relaxed font-sans mb-4 md:mb-8 flex-grow">
            {article.preview}
          </p>

          {/* Footer with progress or action hint */}
          <div className="relative z-10 mt-auto pt-3 md:pt-4 border-t border-border/60 w-full flex justify-between items-center group-hover:border-action-primary-bg/20 transition-colors">
            <span className="text-[10px] text-text-muted uppercase tracking-wider font-mono">
              {progressLabel}
            </span>
            <span className="text-action-primary-bg text-xs font-bold uppercase tracking-wider opacity-0 group-hover:opacity-100 transition-all transform translate-x-2 group-hover:translate-x-0 flex items-center gap-1">
              {article.status === "completed" ? "Review" : "Read Now"}{" "}
              <ChevronLeft size={12} className="rotate-180" />
            </span>
          </div>
        </button>

        {onArticleMarkRead && (
          <button
            type="button"
            aria-label={
              isCompleted
                ? `${article.title} already marked read`
                : `Mark ${article.title} as read`
            }
            onClick={(event) => {
              event.stopPropagation();
              if (!isCompleted && !isMarkingRead) {
                void onArticleMarkRead(article);
              }
            }}
            disabled={isCompleted || isMarkingRead}
            className={`absolute right-3 top-3 z-30 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider transition-all md:right-4 md:top-4 ${
              isCompleted
                ? "border-action-primary-bg/30 bg-action-primary-bg/10 text-action-primary-bg opacity-90"
                : "border-border bg-surface-raised/95 text-text-secondary shadow-soft hover:border-action-primary-bg/40 hover:text-action-primary-bg"
            } disabled:cursor-default`}
          >
            {isMarkingRead ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Check size={12} />
            )}
            <span className="hidden sm:inline">
              {isCompleted ? "Read" : isMarkingRead ? "Saving" : "Mark Read"}
            </span>
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="h-safe-viewport overflow-hidden bg-surface-canvas text-text-primary font-sans selection:bg-action-primary-bg selection:text-action-primary-fg flex flex-col">
      {/* GLOBAL NOISE TEXTURE OVERLAY */}
      <div className="fixed inset-0 opacity-[0.03] pointer-events-none z-50 bg-[url('/noise.svg')]"></div>

      {/* Ambient Background Glow */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden">
        <div className="absolute top-0 left-1/4 w-[800px] h-[800px] bg-action-primary-bg/5 blur-[120px] rounded-full mix-blend-screen opacity-50" />
        <div className="absolute bottom-0 right-1/4 w-[600px] h-[600px] bg-action-secondary-bg/5 blur-[100px] rounded-full mix-blend-screen opacity-30" />
      </div>

      {/* HEADER SECTION */}
      <header className="relative z-[60] border-b border-border/60 bg-surface-canvas/50 backdrop-blur-xl px-4 md:px-12 py-4 md:py-8 flex flex-col md:flex-row md:justify-between md:items-end gap-6 sticky top-0">
        <div className="w-full md:w-auto">
          <div className="flex items-center gap-3 mb-4">
            <button
              onClick={handleBackClick}
              className="w-8 h-8 rounded-full bg-surface-raised flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-card transition-all"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <div className="px-3 py-1 rounded-full bg-action-primary-bg/10 border border-action-primary-bg/20 flex items-center gap-2">
              <TitleIcon size={12} className="text-action-primary-bg" />
              <span className="text-action-primary-bg text-[10px] font-bold tracking-[0.2em] uppercase">
                {title}
              </span>
            </div>
          </div>

          {/* Book Selector (Dropdown) */}
          <div className="relative mb-6">
            <button
              onClick={() => setIsBookMenuOpen(!isBookMenuOpen)}
              className="group flex items-center gap-3 text-3xl md:text-5xl font-serif font-bold text-text-primary tracking-tight hover:text-action-primary-bg transition-colors text-left"
            >
              <span className="line-clamp-1">{currentBookTitle}</span>
              {books.length > 1 && (
                <ChevronDown
                  className={`w-6 h-6 md:w-8 md:h-8 opacity-50 group-hover:opacity-100 transition-transform duration-300 ${isBookMenuOpen ? "rotate-180" : ""}`}
                />
              )}
            </button>

            {/* Dropdown Menu */}
            {isBookMenuOpen && books.length > 0 && (
              <>
                <div
                  className="fixed inset-0 z-[60] bg-text-primary/20 backdrop-blur-sm"
                  onClick={() => setIsBookMenuOpen(false)}
                ></div>
                <div className="absolute left-0 top-full mt-4 w-[320px] md:w-[400px] max-w-[90vw] bg-surface-card border border-border shadow-2xl z-[70] animate-in fade-in zoom-in-95 duration-200 backdrop-blur-xl rounded-2xl overflow-hidden">
                  <div className="max-h-[60vh] overflow-y-auto custom-scrollbar p-2">
                    {books.map((book) => (
                      <button
                        key={book.id || book.filename}
                        onClick={() => {
                          const bookId = book.id || book.filename;
                          if (bookId) {
                            onBookSelect(bookId);
                          }
                          setIsBookMenuOpen(false);
                        }}
                        className={`w-full text-left p-4 rounded-xl transition-all flex items-center justify-between group/item ${selectedBookId === book.filename || selectedBookId === book.id ? "bg-action-primary-bg/10 border border-action-primary-bg/20" : "hover:bg-surface-raised border border-transparent"}`}
                      >
                        <div className="flex flex-col gap-1">
                          <span
                            className={`font-serif font-bold text-lg leading-tight ${selectedBookId === book.filename || selectedBookId === book.id ? "text-action-primary-bg" : "text-text-primary"}`}
                          >
                            {book.title}
                          </span>
                          <span className="text-[10px] font-mono text-text-muted uppercase tracking-wider">
                            {(book.size_bytes / 1024 / 1024).toFixed(1)} MB
                          </span>
                        </div>
                        {(selectedBookId === book.filename ||
                          selectedBookId === book.id) && (
                          <Check
                            size={18}
                            className="text-action-primary-bg flex-shrink-0 ml-4"
                          />
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Search Bar + Recommend Button */}
          {(showSearch || showRecommend) && (
            <div className="flex items-center gap-3">
              {showSearch && (
                <div className="relative flex-1 md:w-96 md:flex-none">
                  <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted pointer-events-none" />
                  <input
                    type="text"
                    placeholder="Filter articles..."
                    value={searchQuery}
                    onChange={(e: ChangeEvent<HTMLInputElement>) =>
                      setSearchQuery(e.target.value)
                    }
                    className="w-full h-12 bg-surface-card border border-border rounded-xl pl-12 pr-12 text-base text-text-primary placeholder:text-text-muted focus:outline-none focus:border-action-primary-bg/50 focus:bg-surface-raised transition-all"
                  />
                  {searchQuery && (
                    <button
                      onClick={() => setSearchQuery("")}
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-full hover:bg-surface-raised text-text-muted hover:text-text-primary transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              )}

              {/* Recommend Button */}
              {showRecommend && (
                <button
                  onClick={() => setIsRecommendModalOpen(true)}
                  className={`h-12 px-4 rounded-xl font-medium text-sm flex items-center gap-2 transition-all ${
                    recommendPrefs &&
                    (recommendPrefs.topics.length > 0 ||
                      recommendPrefs.customKeywords.trim())
                      ? "bg-gradient-to-r from-status-warning-fg/20 to-status-warning-fg/10 border border-status-warning-fg/40 text-status-warning-fg hover:border-status-warning-fg/60"
                      : "bg-surface-card border border-border text-text-secondary hover:text-text-primary hover:bg-surface-raised"
                  }`}
                >
                  <Sparkles size={16} />
                  <span className="hidden md:inline">Recommend</span>
                  {recommendPrefs && recommendPrefs.topics.length > 0 && (
                    <span className="w-5 h-5 rounded-full bg-status-warning-fg text-text-primary text-[10px] font-bold flex items-center justify-center">
                      {recommendPrefs.topics.length}
                    </span>
                  )}
                </button>
              )}
              {onImportLocalText && (
                <button
                  type="button"
                  onClick={() => void onImportLocalText()}
                  disabled={isImportingLocalText}
                  className="h-12 px-4 rounded-xl font-medium text-sm flex items-center gap-2 bg-surface-card border border-border text-text-secondary hover:text-text-primary hover:bg-surface-raised transition-all disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isImportingLocalText ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <Upload size={16} />
                  )}
                  <span className="hidden md:inline">
                    {isImportingLocalText ? "Importing" : "Import Text"}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>

        {showStats && (
          <div className="hidden md:flex items-center gap-4">
            {/* Stats: Completed / Total */}
            {completedArticles.length > 0 && (
              <div className="flex items-center gap-3 px-4 py-2 bg-surface-card/80 border border-action-primary-bg/30 rounded-xl backdrop-blur-md">
                <div className="w-8 h-8 rounded-lg bg-action-primary-bg/10 flex items-center justify-center">
                  <Check size={14} className="text-action-primary-bg" />
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] text-text-muted uppercase tracking-wider leading-none mb-1">
                    Completed
                  </span>
                  <span className="text-sm font-bold text-action-primary-bg font-mono leading-none">
                    {completedArticles.length}/{articles.length}
                  </span>
                </div>
              </div>
            )}
            <div className="flex items-center gap-3 px-4 py-2 bg-surface-card/80 border border-border rounded-xl backdrop-blur-md">
              <div className="w-8 h-8 rounded-lg bg-surface-raised flex items-center justify-center">
                <BookOpen size={14} className="text-text-secondary" />
              </div>
              <div className="flex flex-col">
                <span className="text-[10px] text-text-muted uppercase tracking-wider leading-none mb-1">
                  Articles
                </span>
                <span className="text-sm font-bold text-text-primary font-mono leading-none">
                  {articleCountLabel}
                </span>
              </div>
            </div>
          </div>
        )}
      </header>

      <main
        ref={contentScrollRef}
        className={`relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-4 py-6 md:px-12 md:py-12 ${currentEpisode ? "pb-32" : ""}`}
      >
        {isLoading && articles.length === 0 ? (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-col items-center justify-center gap-3 py-20 text-text-secondary"
          >
            <Loader2 className="animate-spin text-text-secondary" />
            <span className="text-xs font-mono uppercase tracking-widest text-text-muted">
              Loading Library...
            </span>
          </div>
        ) : (
          <>
            {shouldGroupByToc ? (
              <div className="space-y-10 md:space-y-14 max-w-[1920px]">
                {tocArticleGroups.map((group) => (
                  <section
                    key={group.id}
                    role="region"
                    aria-label={group.title}
                    className="space-y-4 md:space-y-6"
                  >
                    <h2 className="text-sm font-bold text-text-muted uppercase tracking-[0.2em] flex items-center gap-4">
                      {group.title}
                      <div className="h-[1px] bg-border flex-grow"></div>
                      <span className="text-text-secondary">
                        {group.units.length}
                      </span>
                    </h2>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 md:gap-6">
                      {group.units.map((article, idx) =>
                        renderArticleCard(article, idx),
                      )}
                    </div>
                  </section>
                ))}
              </div>
            ) : (
              <>
                {/* Non-Completed Articles Section */}
                {nonCompletedArticles.length > 0 && (
                  <>
                    <h2 className="text-sm font-bold text-text-muted uppercase tracking-[0.2em] mb-4 md:mb-8 flex items-center gap-4">
                      01. To Read
                      <div className="h-[1px] bg-border flex-grow"></div>
                      <span className="text-text-secondary">
                        {nonCompletedArticles.length}
                      </span>
                    </h2>

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 md:gap-6 max-w-[1920px] mb-8 md:mb-16">
                      {nonCompletedArticles.map((article, idx) =>
                        renderArticleCard(article, idx),
                      )}
                    </div>
                  </>
                )}

              </>
            )}
            {!shouldGroupByToc && completedArticles.length > 0 && (
              <>
                <h2 className="text-sm font-bold text-action-primary-bg/70 uppercase tracking-[0.2em] mb-4 md:mb-8 flex items-center gap-4">
                  <Check size={14} className="text-action-primary-bg" />
                  Completed
                  <div className="h-[1px] bg-action-primary-bg/20 flex-grow"></div>
                  <span className="text-action-primary-bg">
                    {completedArticles.length}
                  </span>
                </h2>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 md:gap-6 max-w-[1920px]">
                  {completedArticles.map((article, idx) =>
                    renderArticleCard(article, idx),
                  )}
                </div>
              </>
            )}
            {hasMore && filteredArticles.length > 0 && (
              <div className="flex justify-center py-8">
                <button
                  type="button"
                  onClick={onLoadMore}
                  disabled={isLoadingMore || !onLoadMore}
                  className="inline-flex items-center gap-2 rounded-full border border-border bg-surface-card px-5 py-3 text-sm font-semibold text-text-primary shadow-sm transition hover:border-action-primary-bg/50 hover:text-action-primary-bg disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isLoadingMore ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      Loading more chapters...
                    </>
                  ) : (
                    `Load more chapters (${articles.length}/${displayedArticleTotal})`
                  )}
                </button>
              </div>
            )}

            {/* Empty State */}
            {articles.length === 0 && (
              <div className="text-center py-20 text-text-muted">
                <BookOpen size={48} className="mx-auto mb-4 opacity-30" />
                <p>No articles available</p>
              </div>
            )}
          </>
        )}
      </main>

      {/* Recommend Modal */}
      {showRecommend && (
        <RecommendModal
          isOpen={isRecommendModalOpen}
          onClose={() => setIsRecommendModalOpen(false)}
          onApply={handleApplyPrefs}
          initialPrefs={recommendPrefs}
        />
      )}

      {/* Custom styles for ribbon fold */}
      <style>{`
        .clip-fold {
          clip-path: polygon(0 0, 100% 100%, 0 100%);
        }
      `}</style>
    </div>
  );
};

export default UnifiedArticleListView;
