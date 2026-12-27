import type { ComponentType, ChangeEvent } from "react";
import { useNavigate } from "react-router-dom";
import type { MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { groupEpubUnitsByToc } from "@noquitlingo/shared";
import type { EpubTocItem } from "@noquitlingo/shared";
import {
  BookOpen,
  Loader2,
  Check,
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
  showModeLabel?: boolean;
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
} => {
  switch (status) {
    case "completed":
      return {
        borderClass: "border-action-primary-bg/50",
        badgeClass:
          "bg-action-primary-bg/10 text-action-primary-bg border-action-primary-bg/30",
        badgeKey: "reading:library.statuses.completed" satisfies MessageKey,
      };
    case "in_progress":
      return {
        borderClass: "border-status-warning-fg/40",
        badgeClass:
          "bg-status-warning-fg/10 text-status-warning-fg border-status-warning-fg/30",
        badgeKey: "reading:library.statuses.inProgress" satisfies MessageKey,
      };
    default: // 'not_started' or undefined
      return {
        borderClass: "border-border",
        badgeClass: null,
        badgeKey: null,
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
  showModeLabel = true,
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

    const isCompleted = article.status === "completed";
    const canMarkRead = Boolean(onArticleMarkRead) && !isCompleted;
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
          className={`relative flex h-full w-full flex-col items-start overflow-hidden rounded-2xl border bg-surface-card/85 p-4 text-start backdrop-blur-sm transition-all duration-500 hover:-translate-y-1 hover:border-action-primary-bg/50 hover:shadow-[0_10px_40px_-10px_rgba(var(--color-action-primary-bg-rgb),0.1)] md:p-6 ${statusConfig.borderClass}`}
        >
          {/* Background Gradient */}
          <div className="absolute inset-0 bg-gradient-to-br from-surface-raised/80 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-500 pointer-events-none" />

          <div
            className={`relative z-10 mb-3 flex w-full flex-wrap items-center gap-2 md:mb-5 ${canMarkRead ? "pe-8" : ""}`}
          >
            <span className="shrink-0 whitespace-nowrap rounded border border-border bg-surface-raised px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-action-primary-bg transition-colors group-hover:border-action-primary-bg/50">
              {t("reading:library.labels.unitNumber", {
                number: formatter
                  .formatNumber(unitNumber, { minimumIntegerDigits: 2 })
                  .padStart(2, "0"),
              })}
            </span>
            {/* Status Badge */}
            {statusConfig.badgeKey && (!isCompleted || shouldGroupByToc) && (
              <span
                className={`shrink-0 whitespace-nowrap rounded border px-2 py-1 text-[9px] font-bold uppercase tracking-wider ${statusConfig.badgeClass}`}
              >
                {t(statusConfig.badgeKey)}
              </span>
            )}
            {/* Recent Badge */}
            {isRecent && (
              <span className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-status-warning-fg/30 bg-status-warning-fg/10 px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-status-warning-fg">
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

        {canMarkRead && onArticleMarkRead && (
          <button
            type="button"
            aria-label={t("reading:library.a11y.markAsRead", {
              title: article.title,
            })}
            title={t(
              isMarkingRead
                ? "reading:library.actions.saving"
                : "reading:library.actions.markRead",
            )}
            onClick={(event) => {
              event.stopPropagation();
              if (!isMarkingRead) {
                void onArticleMarkRead(article);
              }
            }}
            disabled={isMarkingRead}
            className="absolute end-3 top-3 z-30 inline-flex h-8 w-8 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-action-primary-bg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action-primary-bg disabled:cursor-default md:end-5 md:top-5"
          >
            {isMarkingRead ? (
              <Loader2 size={16} className="animate-spin" />
            ) : (
              <Check size={16} />
            )}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="h-safe-viewport-titlebar overflow-hidden bg-surface-canvas text-text-primary font-sans selection:bg-action-primary-bg selection:text-action-primary-fg flex flex-col">
      {/* GLOBAL NOISE TEXTURE OVERLAY */}
      <div className="fixed inset-0 opacity-[0.03] pointer-events-none z-50 bg-[url('/noise.svg')]"></div>

      {/* Ambient Background Glow */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden">
        <div className="absolute top-0 left-1/4 w-[800px] h-[800px] bg-action-primary-bg/5 blur-[120px] rounded-full mix-blend-screen opacity-50" />
        <div className="absolute bottom-0 right-1/4 w-[600px] h-[600px] bg-action-secondary-bg/5 blur-[100px] rounded-full mix-blend-screen opacity-30" />
      </div>

      <header className="relative z-[60] shrink-0 border-b border-border/60 bg-surface-canvas/80 px-4 py-3 backdrop-blur-xl md:px-12 md:py-4">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={handleBackClick}
            aria-label={t("reading:actions.back")}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-raised text-text-secondary transition-colors hover:bg-surface-cardHover hover:text-text-primary"
          >
            <BackChevronIcon className="h-5 w-5" />
          </button>
          {showModeLabel && (
            <div className="hidden shrink-0 items-center gap-2 rounded-full border border-action-primary-bg/20 bg-action-primary-bg/10 px-3 py-1 sm:flex">
              <TitleIcon size={12} className="text-action-primary-bg" />
              <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-action-primary-bg">
                {displayTitle}
              </span>
            </div>
          )}

          {/* Book Selector (Dropdown) */}
          <div className="relative min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setIsBookMenuOpen(!isBookMenuOpen)}
              className="group flex min-w-0 max-w-full items-center gap-2 text-start font-serif text-xl font-bold tracking-tight text-text-primary transition-colors hover:text-action-primary-bg md:text-2xl"
            >
              <span className="truncate">{currentBookTitle}</span>
              {books.length > 1 && (
                <ChevronDown
                  className={`h-5 w-5 shrink-0 opacity-50 transition-transform duration-300 group-hover:opacity-100 ${isBookMenuOpen ? "rotate-180" : ""}`}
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
        </div>

        {(showSearch || showStats) && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {showSearch && (
              <div className="relative w-full sm:w-80">
                <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
                <input
                  type="text"
                  placeholder={t("reading:library.searchPlaceholder")}
                  value={searchQuery}
                  onChange={(e: ChangeEvent<HTMLInputElement>) =>
                    setSearchQuery(e.target.value)
                  }
                  className="h-10 w-full rounded-lg border border-border bg-surface-card ps-10 pe-10 text-sm text-text-primary placeholder:text-text-muted transition-colors focus:border-action-primary-bg/50 focus:bg-surface-raised focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label={t("reading:library.actions.clearSearch")}
                    className="absolute end-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            )}

            {showStats && (
              <div className="ms-auto hidden items-center gap-5 text-xs text-text-secondary md:flex">
                {completedArticles.length > 0 && (
                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                    <Check size={14} className="text-action-primary-bg" />
                    <span>{t("reading:library.statuses.completed")}</span>
                    <span className="font-semibold tabular-nums text-text-primary">
                      {completedArticles.length}/{articles.length}
                    </span>
                  </div>
                )}
                <div className="whitespace-nowrap">
                  {t("reading:library.counts.article", {
                    count: displayedArticleTotal,
                    formattedCount: formatter.formatNumber(
                      displayedArticleTotal,
                    ),
                  })}
                  {displayedArticleTotal > articles.length && (
                    <span className="ms-1 font-semibold tabular-nums text-text-primary">
                      ({articleCountLabel})
                    </span>
                  )}
                </div>
              </div>
            )}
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
