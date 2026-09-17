import type { ComponentType, ChangeEvent } from "react";
import { useNavigate } from "react-router-dom";
import type { MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { groupEpubUnitsByToc } from "@lumoralingo/shared";
import type { EpubTocItem } from "@lumoralingo/shared";
import {
  BookOpen,
  Loader2,
  Check,
  Clock,
  Zap,
  ChevronDown,
  Search,
  X,
} from "lucide-react";
import { useState, useEffect, useMemo, useRef } from "react";
import { usePodcast } from "../../context/PodcastContext"; // Import Podcast Context
import { navigateBackOr } from "../../utils/navigation";
import { BackChevronIcon, ForwardChevronIcon } from "../ui/DirectionalIcons";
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
}

interface BookItem {
  filename?: string;
  id?: string;
  title: string;
  size_bytes: number;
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
  markingReadSourceIds?: Set<string>;
  onLoadMore?: () => void;
  onBack?: () => void;
  isLoading?: boolean;
  isLoadingMore?: boolean;
  hasMore?: boolean;
  title?: string;
  icon?: ComponentType<{ size?: number; className?: string }>;
  showSearch?: boolean;
  showStats?: boolean;
}

/**
 * Get status styling based on article status
 */
const getStatusConfig = (
  status?: ArticleStatus,
): {
  borderClass: string;
  badgeClass: string | null;
  badgeKey: MessageKey | null;
  Icon: typeof Check | null;
  iconClass: string | null;
} => {
  switch (status) {
    case "completed":
      return {
        borderClass: "border-action-primary-bg/50",
        badgeClass:
          "bg-action-primary-bg/10 text-action-primary-bg border-action-primary-bg/30",
        badgeKey: "reading:library.statuses.completed" satisfies MessageKey,
        Icon: Check,
        iconClass: "text-action-primary-bg",
      };
    case "in_progress":
      return {
        borderClass: "border-status-warning-fg/40",
        badgeClass:
          "bg-status-warning-fg/10 text-status-warning-fg border-status-warning-fg/30",
        badgeKey: "reading:library.statuses.inProgress" satisfies MessageKey,
        Icon: Clock,
        iconClass: "text-status-warning-fg",
      };
    default: // 'not_started' or undefined
      return {
        borderClass: "border-border",
        badgeClass: null,
        badgeKey: null,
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
  markingReadSourceIds,
  onLoadMore,
  onBack, // Optional custom back handler

  // Status
  isLoading,
  isLoadingMore = false,
  hasMore = false,

  // Configuration
  title,
  icon: TitleIcon = BookOpen,
  showSearch = true,
  showStats = true,
}: UnifiedArticleListViewProps) => {
  const navigate = useNavigate();
  const { formatter, t } = useI18n();
  const { currentEpisode } = usePodcast() as PodcastContextState; // Get current episode state
  const contentScrollRef = useRef<HTMLElement | null>(null);
  const [isBookMenuOpen, setIsBookMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // Scroll to top on mount
  useEffect(() => {
    contentScrollRef.current?.scrollTo({ top: 0, left: 0, behavior: "auto" });
    window.scrollTo(0, 0);
  }, []);

  // Find current book
  const currentBook = books.find(
    (b) => b.filename === selectedBookId || b.id === selectedBookId,
  );
  const currentBookTitle = currentBook
    ? currentBook.title
    : t("reading:library.fallbackTitle");
  const displayTitle = title || t("reading:library.defaultTitle");
  const displayedArticleTotal =
    typeof totalArticleCount === "number" && totalArticleCount > articles.length
      ? totalArticleCount
      : articles.length;
  const articleCountLabel =
    displayedArticleTotal > articles.length
      ? `${formatter.formatNumber(articles.length)}/${formatter.formatNumber(displayedArticleTotal)}`
      : formatter.formatNumber(articles.length);

  // Filter articles based on search query
  const filteredArticles = useMemo(() => {
    return articles.filter((article) => {
      if (!searchQuery) return true;
      return article.title.toLowerCase().includes(searchQuery.toLowerCase());
    });
  }, [articles, searchQuery]);

  // Separate completed and non-completed articles
  const completedArticles = filteredArticles.filter(
    (a) => a.status === "completed",
  );
  const nonCompletedArticles = filteredArticles.filter(
    (a) => a.status !== "completed",
  );
  const tocArticleGroups = useMemo(() => {
    if (!Array.isArray(toc) || toc.length === 0) return [];
    return groupEpubUnitsByToc(toc, filteredArticles, { formatter, t });
  }, [filteredArticles, formatter, t, toc]);
  const shouldGroupByToc =
    filteredArticles.length > 0 && tocArticleGroups.length > 0;
  const [now] = useState(() => Date.now());

  const handleBackClick = () => {
    if (onBack) {
      onBack();
    } else {
      navigateBackOr(navigate);
    }
  };

  const renderArticleCard = (article: ArticleItem) => {
    const statusConfig = getStatusConfig(article.status);
    // Calculate display index based on original full list to keep numbering consistent
    const originalIndex = articles.indexOf(article);
    const displayIdx = originalIndex + 1;
    const explicitIndex = Number(article.index);
    const unitNumber = Number.isFinite(explicitIndex)
      ? Math.max(0, explicitIndex) + 1
      : displayIdx;

    const canShowMarkRead = Boolean(onArticleMarkRead);
    const isCompleted = article.status === "completed";
    const isMarkingRead = Boolean(markingReadSourceIds?.has(article.source_id));

    // Check if recently accessed (within 24 hours)
    const lastActivity = getUnifiedArticleActivityTimestamp(article);
    const isRecent = lastActivity > now - 24 * 60 * 60 * 1000;
    const progressLabel = getUnifiedArticleProgressLabel(article, {
      formatter,
      t,
    });

    return (
      <div key={article.source_id} className="group relative h-full">
        <button
          onClick={() => onArticleSelect(article.source_id)}
          className={`relative flex h-full w-full flex-col items-start overflow-hidden rounded-2xl border bg-surface-card/85 p-4 text-start backdrop-blur-sm transition-all duration-500 hover:-translate-y-1 hover:border-action-primary-bg/50 hover:shadow-[0_10px_40px_-10px_rgba(var(--color-action-primary-bg-rgb),0.1)] md:p-8 ${statusConfig.borderClass}`}
        >
          {/* Background Gradient */}
          <div className="absolute inset-0 bg-gradient-to-br from-surface-raised/80 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-500 pointer-events-none" />

          {/* Corner Index + Status Icon */}
          <div
            className={`absolute end-0 p-3 md:p-4 flex items-center gap-2 ${canShowMarkRead ? "top-10" : "top-0"}`}
          >
            {statusConfig.Icon && (
              <statusConfig.Icon
                size={14}
                className={statusConfig.iconClass ?? undefined}
              />
            )}
            <span className="opacity-30 text-[10px] font-mono text-text-muted group-hover:text-action-primary-bg transition-colors">
              {String(unitNumber).padStart(2, "0")}
            </span>
          </div>

          <div className="relative z-10 flex items-center gap-2 mb-3 w-full pe-20 md:mb-6">
            <span className="px-2 py-1 bg-surface-raised text-action-primary-bg text-[10px] font-bold uppercase tracking-wider border border-border group-hover:border-action-primary-bg/50 rounded transition-colors">
              {t("reading:library.labels.unitNumber", {
                number: formatter
                  .formatNumber(unitNumber, { minimumIntegerDigits: 2 })
                  .padStart(2, "0"),
              })}
            </span>
            {/* Status Badge */}
            {statusConfig.badgeKey && (
              <span
                className={`px-2 py-1 text-[9px] font-bold uppercase tracking-wider border rounded ${statusConfig.badgeClass}`}
              >
                {t(statusConfig.badgeKey)}
              </span>
            )}
            {/* Recent Badge */}
            {isRecent && (
              <span className="px-2 py-1 text-[9px] font-bold uppercase tracking-wider border rounded bg-status-warning-fg/10 text-status-warning-fg border-status-warning-fg/30 flex items-center gap-1">
                <Zap size={8} /> {t("reading:library.statuses.recent")}
              </span>
            )}
          </div>

          <h3
            dir="auto"
            className="relative z-10 text-lg md:text-2xl font-serif font-bold text-text-primary group-hover:text-action-primary-bg transition-colors mb-2 md:mb-4 line-clamp-2 md:line-clamp-3 leading-tight md:min-h-[3rem]"
          >
            {article.title}
          </h3>

          <p
            dir="auto"
            className="relative z-10 text-xs md:text-sm text-text-secondary line-clamp-2 md:line-clamp-3 leading-relaxed font-sans mb-4 md:mb-8 flex-grow"
          >
            {article.preview}
          </p>

          {/* Footer with progress or action hint */}
          <div className="relative z-10 mt-auto pt-3 md:pt-4 border-t border-border/60 w-full flex justify-between items-center group-hover:border-action-primary-bg/20 transition-colors">
            <span className="text-[10px] text-text-muted uppercase tracking-wider font-mono">
              {progressLabel}
            </span>
            <span className="text-action-primary-bg text-xs font-bold uppercase tracking-wider opacity-0 group-hover:opacity-100 flex translate-x-2 transform items-center gap-1 transition-all group-hover:translate-x-0 rtl:-translate-x-2">
              {t(
                article.status === "completed"
                  ? "reading:library.actions.review"
                  : "reading:library.actions.readNow",
              )}{" "}
              <ForwardChevronIcon size={12} />
            </span>
          </div>
        </button>

        {onArticleMarkRead && (
          <button
            type="button"
            aria-label={t(
              isCompleted
                ? "reading:library.a11y.alreadyMarkedRead"
                : "reading:library.a11y.markAsRead",
              { title: article.title },
            )}
            onClick={(event) => {
              event.stopPropagation();
              if (!isCompleted && !isMarkingRead) {
                void onArticleMarkRead(article);
              }
            }}
            disabled={isCompleted || isMarkingRead}
            className={`absolute end-3 top-3 z-30 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider transition-all md:end-4 md:top-4 ${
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
              {t(
                isCompleted
                  ? "reading:library.actions.read"
                  : isMarkingRead
                    ? "reading:library.actions.saving"
                    : "reading:library.actions.markRead",
              )}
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
              className="w-8 h-8 rounded-full bg-surface-raised flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-cardHover transition-all"
            >
              <BackChevronIcon className="w-5 h-5" />
            </button>
            <div className="px-3 py-1 rounded-full bg-action-primary-bg/10 border border-action-primary-bg/20 flex items-center gap-2">
              <TitleIcon size={12} className="text-action-primary-bg" />
              <span className="text-action-primary-bg text-[10px] font-bold tracking-[0.2em] uppercase">
                {displayTitle}
              </span>
            </div>
          </div>

          {/* Book Selector (Dropdown) */}
          <div className="relative mb-6">
            <button
              onClick={() => setIsBookMenuOpen(!isBookMenuOpen)}
              className="group flex items-center gap-3 text-3xl md:text-5xl font-serif font-bold text-text-primary tracking-tight hover:text-action-primary-bg transition-colors text-start"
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
                <div className="absolute start-0 top-full mt-4 w-[320px] md:w-[400px] max-w-[90vw] bg-surface-card border border-border shadow-2xl z-[70] animate-in fade-in zoom-in-95 duration-200 backdrop-blur-xl rounded-2xl overflow-hidden">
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
                        className={`w-full p-4 text-start rounded-xl transition-all flex items-center justify-between group/item ${selectedBookId === book.filename || selectedBookId === book.id ? "bg-action-primary-bg/10 border border-action-primary-bg/20" : "hover:bg-surface-raisedHover border border-transparent"}`}
                      >
                        <div className="flex flex-col gap-1">
                          <span
                            className={`font-serif font-bold text-lg leading-tight ${selectedBookId === book.filename || selectedBookId === book.id ? "text-action-primary-bg" : "text-text-primary"}`}
                          >
                            {book.title}
                          </span>
                          <span className="text-[10px] font-mono text-text-muted uppercase tracking-wider">
                            {formatter.formatFileSize(book.size_bytes)}
                          </span>
                        </div>
                        {(selectedBookId === book.filename ||
                          selectedBookId === book.id) && (
                          <Check
                            size={18}
                            className="ms-4 flex-shrink-0 text-action-primary-bg"
                          />
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Search Bar */}
          {showSearch && (
            <div className="flex items-center gap-3">
              <div className="relative flex-1 md:w-96 md:flex-none">
                <Search className="absolute start-4 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted pointer-events-none" />
                <input
                  type="text"
                  placeholder={t("reading:library.searchPlaceholder")}
                  value={searchQuery}
                  onChange={(e: ChangeEvent<HTMLInputElement>) =>
                    setSearchQuery(e.target.value)
                  }
                  className="w-full h-12 bg-surface-card border border-border rounded-xl ps-12 pe-12 text-base text-text-primary placeholder:text-text-muted focus:outline-none focus:border-action-primary-bg/50 focus:bg-surface-raised transition-all"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery("")}
                    aria-label={t("reading:library.actions.clearSearch")}
                    className="absolute end-3 top-1/2 -translate-y-1/2 p-1 rounded-full hover:bg-surface-raisedHover text-text-muted hover:text-text-primary transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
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
                    {t("reading:library.statuses.completed")}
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
                  {t("reading:library.counts.article", {
                    count: displayedArticleTotal,
                    formattedCount: formatter.formatNumber(
                      displayedArticleTotal,
                    ),
                  })}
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
              {t("reading:library.loading.library")}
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
                        {formatter.formatNumber(group.units.length)}
                      </span>
                    </h2>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 md:gap-6">
                      {group.units.map((article) => renderArticleCard(article))}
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
                      {t("reading:library.sections.toRead", { order: "01" })}
                      <div className="h-[1px] bg-border flex-grow"></div>
                      <span className="text-text-secondary">
                        {formatter.formatNumber(nonCompletedArticles.length)}
                      </span>
                    </h2>

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 md:gap-6 max-w-[1920px] mb-8 md:mb-16">
                      {nonCompletedArticles.map((article) =>
                        renderArticleCard(article),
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
                  {t("reading:library.statuses.completed")}
                  <div className="h-[1px] bg-action-primary-bg/20 flex-grow"></div>
                  <span className="text-action-primary-bg">
                    {formatter.formatNumber(completedArticles.length)}
                  </span>
                </h2>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 md:gap-6 max-w-[1920px]">
                  {completedArticles.map((article) =>
                    renderArticleCard(article),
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
                      {t("reading:library.loading.chapters")}
                    </>
                  ) : (
                    t("reading:library.loading.loadMore", {
                      loaded: formatter.formatNumber(articles.length),
                      total: formatter.formatNumber(displayedArticleTotal),
                    })
                  )}
                </button>
              </div>
            )}

            {/* Empty State */}
            {articles.length === 0 && (
              <div className="text-center py-20 text-text-muted">
                <BookOpen size={48} className="mx-auto mb-4 opacity-30" />
                <p>{t("reading:library.empty")}</p>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
};

export default UnifiedArticleListView;
