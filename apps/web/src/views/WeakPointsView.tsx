import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { useNavigate } from "react-router-dom";
import {
  isMessageDescriptor,
  message as describeMessage,
  type MessageDescriptor,
  type MessageKey,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { BackChevronIcon } from "../components/ui/DirectionalIcons";
import {
  ChevronDown,
  Search,
  Filter,
  BookOpen,
  Clock,
  Brain,
  Calendar,
  Loader2,
  ArrowDown,
} from "lucide-react";

import {
  getUnfamiliarItems,
  type UnfamiliarItem,
  type UnfamiliarItemType,
  type UnfamiliarSortType,
} from "../api/client";
import { navigateBackOr } from "../utils/navigation";
import { useDetailedActivitySource } from "../currentActivity/useDetailedActivitySource";
import { resolveWebActionFailure } from "../utils/actionFailureReporting";

export type WeakPointsOpenMenu = "type" | "sort" | null;

const typeOptions: { value: UnfamiliarItemType; labelKey: MessageKey }[] = [
  { value: "all", labelKey: "learning:weakPoints.types.all" },
  { value: "word", labelKey: "learning:weakPoints.types.word" },
  { value: "phrase", labelKey: "learning:weakPoints.types.phrase" },
];

const sortOptions: { value: UnfamiliarSortType; labelKey: MessageKey }[] = [
  { value: "recent", labelKey: "learning:weakPoints.sort.recent" },
  { value: "count", labelKey: "learning:weakPoints.sort.count" },
];

const getItemKey = (item: UnfamiliarItem) => `${item.item_type}:${item.text}`;

export interface WeakPointsSurfaceProps {
  loading: boolean;
  loadingMore: boolean;
  error: MessageDescriptor | string | null;
  loadMoreError: MessageDescriptor | string | null;
  items: UnfamiliarItem[];
  total: number;
  hasMore: boolean;
  typeFilter: UnfamiliarItemType;
  sort: UnfamiliarSortType;
  query: string;
  openMenu: WeakPointsOpenMenu;
  expandedItems: Set<string>;
  expandedContexts: Set<string>;
  filterMenuRef?: RefObject<HTMLDivElement | null>;
  onBack: () => void;
  onQueryChange: (next: string) => void;
  onTypeFilterChange: (next: UnfamiliarItemType) => void;
  onSortChange: (next: UnfamiliarSortType) => void;
  onOpenMenuChange: (next: WeakPointsOpenMenu) => void;
  onToggleItemExpanded: (itemKey: string) => void;
  onToggleContextExpanded: (contextKey: string) => void;
  onToggleExpandAll: () => void;
  onRetry: () => void;
  onLoadMore: () => void;
}

// Legacy standalone Weak Points page; the route is registered but is not
// linked from user-facing navigation.
const WeakPointsView = () => {
  const PAGE_SIZE = 40;
  const navigate = useNavigate();
  const { t } = useI18n();
  const requestIdRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<MessageDescriptor | null>(
    null,
  );
  const [items, setItems] = useState<UnfamiliarItem[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);

  const [typeFilter, setTypeFilter] = useState<UnfamiliarItemType>("all");
  const [sort, setSort] = useState<UnfamiliarSortType>("recent");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [openMenu, setOpenMenu] = useState<"type" | "sort" | null>(null);
  const [expandedItems, setExpandedItems] = useState<Set<string>>(new Set());
  const [expandedContexts, setExpandedContexts] = useState<Set<string>>(
    new Set(),
  );

  const filterMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (!filterMenuRef.current) return;
      const target = event.target;
      if (target instanceof Node && !filterMenuRef.current.contains(target)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 350);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadItems = async ({ append }: { append: boolean }) => {
    const requestId = ++requestIdRef.current;
    const nextOffset = append ? items.length : 0;

    if (append) {
      setLoadingMore(true);
      setLoadMoreError(null);
    } else {
      setLoading(true);
      setError(null);
      setLoadMoreError(null);
    }

    try {
      const data = await getUnfamiliarItems(
        typeFilter,
        sort,
        PAGE_SIZE,
        nextOffset,
        debouncedQuery,
      );

      if (requestIdRef.current !== requestId) return;

      const received = data.items || [];
      const merged = append ? [...items, ...received] : received;
      setItems(merged);
      setTotal(data.total || 0);
      setHasMore(merged.length < (data.total || 0));
    } catch (e) {
      const feedback = resolveWebActionFailure(
        e,
        {
          titleDescriptor: describeMessage(
            append
              ? "learning:weakPoints.errors.moreTitle"
              : "learning:weakPoints.errors.title",
          ),
          messageDescriptor: describeMessage(
            append
              ? "learning:weakPoints.errors.moreMessage"
              : "learning:weakPoints.errors.message",
          ),
        },
        {
          operation: append ? "weak_points.load_more" : "weak_points.load",
        },
      );
      if (requestIdRef.current === requestId) {
        if (append) {
          setLoadMoreError(feedback.messageDescriptor);
        } else {
          setError(feedback.messageDescriptor);
          setItems([]);
          setTotal(0);
          setHasMore(false);
        }
      }
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    loadItems({ append: false });
    setExpandedItems(new Set());
    setExpandedContexts(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeFilter, sort, debouncedQuery]);

  const toggleItemExpanded = (itemKey: string) => {
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(itemKey)) {
        next.delete(itemKey);
      } else {
        next.add(itemKey);
      }
      return next;
    });
  };

  const toggleExpandAll = () => {
    const allExpanded =
      items.length > 0 &&
      items.every((item) => expandedItems.has(getItemKey(item)));
    if (allExpanded) {
      setExpandedItems(new Set());
      return;
    }
    setExpandedItems(new Set(items.map((item) => getItemKey(item))));
  };

  useDetailedActivitySource({
    ownerId: "web:weak-points",
    domain: "insights",
    activity: "inspecting",
    title: t("learning:weakPoints.activityTitle"),
    data: {
      loading,
      query: debouncedQuery || undefined,
      itemType: typeFilter,
      sort,
      visibleResultCount: items.length,
      totalResultCount: total,
      expandedItems: Array.from(expandedItems).slice(0, 5),
    },
  });

  return (
    <WeakPointsSurface
      loading={loading}
      loadingMore={loadingMore}
      error={error}
      loadMoreError={loadMoreError}
      items={items}
      total={total}
      hasMore={hasMore}
      typeFilter={typeFilter}
      sort={sort}
      query={query}
      openMenu={openMenu}
      expandedItems={expandedItems}
      expandedContexts={expandedContexts}
      filterMenuRef={filterMenuRef}
      onBack={() => navigateBackOr(navigate)}
      onQueryChange={setQuery}
      onTypeFilterChange={setTypeFilter}
      onSortChange={setSort}
      onOpenMenuChange={setOpenMenu}
      onToggleItemExpanded={toggleItemExpanded}
      onToggleContextExpanded={(contextKey) => {
        setExpandedContexts((prev) => {
          const next = new Set(prev);
          if (next.has(contextKey)) {
            next.delete(contextKey);
          } else {
            next.add(contextKey);
          }
          return next;
        });
      }}
      onToggleExpandAll={toggleExpandAll}
      onRetry={() => loadItems({ append: false })}
      onLoadMore={() => loadItems({ append: true })}
    />
  );
};

export const WeakPointsSurface = ({
  loading,
  loadingMore,
  error,
  loadMoreError,
  items,
  total,
  hasMore,
  typeFilter,
  sort,
  query,
  openMenu,
  expandedItems,
  expandedContexts,
  filterMenuRef,
  onBack,
  onQueryChange,
  onTypeFilterChange,
  onSortChange,
  onOpenMenuChange,
  onToggleItemExpanded,
  onToggleContextExpanded,
  onToggleExpandAll,
  onRetry,
  onLoadMore,
}: WeakPointsSurfaceProps) => {
  const { formatMessage, formatter, t } = useI18n();
  const filteredItems = items;
  const displayError = error
    ? isMessageDescriptor(error)
      ? formatMessage(error)
      : error
    : null;
  const displayLoadMoreError = loadMoreError
    ? isMessageDescriptor(loadMoreError)
      ? formatMessage(loadMoreError)
      : loadMoreError
    : null;

  const allExpanded = useMemo(() => {
    if (filteredItems.length === 0) return false;
    return filteredItems.every((item) => expandedItems.has(getItemKey(item)));
  }, [filteredItems, expandedItems]);

  const renderDropdown = <T extends string>({
    icon,
    value,
    options,
    isOpen,
    onToggle,
    onSelect,
    prefixKey,
  }: {
    icon: ReactNode;
    value: T;
    options: { value: T; labelKey: MessageKey }[];
    isOpen: boolean;
    onToggle: () => void;
    onSelect: (next: T) => void;
    prefixKey: MessageKey;
  }) => {
    const active = options.find((option) => option.value === value);
    return (
      <div className="relative">
        <button
          type="button"
          onClick={onToggle}
          className="w-full h-[42px] flex items-center gap-2 px-3 rounded-lg bg-surface-card border border-border hover:border-border-hover transition-colors"
        >
          <span className="text-text-muted">{icon}</span>
          <span className="text-sm text-text-primary truncate">
            {t(prefixKey)}: {active ? t(active.labelKey) : ""}
          </span>
          <ChevronDown
            className={`w-4 h-4 ms-auto text-text-muted transition-transform ${isOpen ? "rotate-180" : ""}`}
          />
        </button>

        {isOpen && (
          <div className="absolute left-0 right-0 mt-2 rounded-xl border border-border bg-surface-card shadow-2xl overflow-hidden z-40">
            {options.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => {
                  onSelect(option.value);
                  onOpenMenuChange(null);
                }}
                className={`w-full text-start px-3 py-2.5 text-sm transition-colors ${
                  option.value === value
                    ? "bg-action-primary-bg/20 text-action-primary-bg"
                    : "text-text-primary hover:bg-surface-canvas"
                }`}
              >
                {t(option.labelKey)}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const stats = useMemo(() => {
    const wordCount = items.filter((item) => item.item_type === "word").length;
    const phraseCount = items.filter(
      (item) => item.item_type === "phrase",
    ).length;
    const inQueueCount = items.filter((item) => item.in_review_queue).length;
    return { wordCount, phraseCount, inQueueCount };
  }, [items]);

  return (
    <section className="relative h-safe-viewport overflow-y-auto overscroll-y-contain bg-surface-canvas text-text-primary">
      <div className="fixed inset-0 bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
      <div className="fixed inset-0 opacity-30 pointer-events-none">
        <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
      </div>

      <div className="relative z-10 max-w-6xl mx-auto px-3 md:px-6 py-4 md:py-6 pb-14 md:pb-16">
        <header className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-4">
            <button
              onClick={onBack}
              className="w-10 h-10 rounded-xl bg-surface-card border border-border text-text-muted hover:text-text-primary hover:bg-surface-raisedHover transition-colors flex items-center justify-center"
            >
              <BackChevronIcon className="w-5 h-5" />
            </button>
            <div>
              <p className="text-[10px] uppercase tracking-[0.2em] text-action-primary-bg font-bold">
                {t("learning:weakPoints.eyebrow")}
              </p>
              <h1 className="text-2xl md:text-3xl font-serif font-bold tracking-tight">
                {t("learning:weakPoints.title")}
              </h1>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5 md:gap-2 w-full md:w-auto">
            <div className="px-2 py-1.5 rounded-lg bg-surface-card border border-border text-center min-w-[78px]">
              <p className="text-[10px] text-text-muted uppercase tracking-widest">
                {t("learning:weakPoints.stats.words")}
              </p>
              <p className="text-sm md:text-base font-mono font-bold text-action-primary-bg">
                {formatter.formatNumber(stats.wordCount)}
              </p>
            </div>
            <div className="px-2 py-1.5 rounded-lg bg-surface-card border border-border text-center min-w-[78px]">
              <p className="text-[10px] text-text-muted uppercase tracking-widest">
                {t("learning:weakPoints.stats.phrases")}
              </p>
              <p className="text-sm md:text-base font-mono font-bold text-status-info-fg">
                {formatter.formatNumber(stats.phraseCount)}
              </p>
            </div>
            <div className="px-2 py-1.5 rounded-lg bg-surface-card border border-border text-center min-w-[78px]">
              <p className="text-[10px] text-text-muted uppercase tracking-widest">
                {t("learning:weakPoints.stats.inQueue")}
              </p>
              <p className="text-sm md:text-base font-mono font-bold text-status-warning-fg">
                {formatter.formatNumber(stats.inQueueCount)}
              </p>
            </div>
          </div>
        </header>

        <div
          ref={filterMenuRef}
          className="relative z-30 bg-surface-card/90 border border-border rounded-2xl p-3 md:p-4 mb-4 backdrop-blur-sm"
        >
          <div className="grid grid-cols-1 md:grid-cols-[1fr_180px_220px] gap-2">
            <label className="flex items-center gap-2 px-3 py-2 rounded-lg bg-surface-card border border-border h-[42px]">
              <Search className="w-4 h-4 text-text-muted" />
              <input
                value={query}
                onChange={(e) => onQueryChange(e.target.value)}
                placeholder={t("learning:weakPoints.search")}
                className="w-full bg-transparent text-sm outline-none placeholder:text-text-muted"
              />
            </label>

            {renderDropdown<UnfamiliarItemType>({
              icon: <Filter className="w-4 h-4" />,
              value: typeFilter,
              options: typeOptions,
              isOpen: openMenu === "type",
              onToggle: () =>
                onOpenMenuChange(openMenu === "type" ? null : "type"),
              onSelect: onTypeFilterChange,
              prefixKey: "learning:weakPoints.filterType",
            })}

            {renderDropdown<UnfamiliarSortType>({
              icon: <Clock className="w-4 h-4" />,
              value: sort,
              options: sortOptions,
              isOpen: openMenu === "sort",
              onToggle: () =>
                onOpenMenuChange(openMenu === "sort" ? null : "sort"),
              onSelect: onSortChange,
              prefixKey: "learning:weakPoints.filterSort",
            })}
          </div>
        </div>

        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="text-[11px] text-text-muted font-mono tracking-wider uppercase">
            {loading
              ? t("learning:weakPoints.loading")
              : t("learning:weakPoints.loadedSummary", {
                  loaded: formatter.formatNumber(filteredItems.length),
                  total: formatter.formatNumber(total),
                })}
          </div>
          {!loading && filteredItems.length > 0 && (
            <button
              type="button"
              onClick={onToggleExpandAll}
              className="text-[11px] px-2.5 py-1 rounded-md bg-surface-card border border-border text-text-secondary hover:bg-surface-raisedHover hover:text-text-primary transition-colors"
            >
              {t(
                allExpanded
                  ? "learning:weakPoints.collapseAll"
                  : "learning:weakPoints.expandAll",
              )}
            </button>
          )}
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20 text-text-secondary gap-3">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span>{t("learning:weakPoints.building")}</span>
          </div>
        ) : displayError ? (
          <div
            role="alert"
            className="rounded-xl border border-status-error-fg/30 bg-status-error-fg/10 p-6 text-status-error-fg"
          >
            <p>{displayError}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-3 rounded-lg border border-status-error-fg/40 px-3 py-2 text-sm font-semibold hover:bg-status-error-fg/10"
            >
              {t("learning:weakPoints.tryAgain")}
            </button>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="p-10 rounded-2xl border border-border bg-surface-card text-center text-text-secondary">
            {t("learning:weakPoints.emptyFiltered")}
          </div>
        ) : (
          <div className="relative z-0 space-y-2.5">
            {filteredItems.map((item) => (
              <article
                key={getItemKey(item)}
                role="button"
                tabIndex={0}
                onClick={() => onToggleItemExpanded(getItemKey(item))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onToggleItemExpanded(getItemKey(item));
                  }
                }}
                className="rounded-xl border border-border bg-surface-card/90 p-3 md:p-4 backdrop-blur-sm cursor-pointer hover:border-border-hover transition-colors"
              >
                <div className="flex items-start justify-between gap-2.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 mb-1.5 flex-wrap">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] uppercase tracking-wider font-bold ${
                          item.item_type === "phrase"
                            ? "bg-status-info-fg/15 text-status-info-fg border border-status-info-fg/30"
                            : "bg-action-primary-bg/15 text-action-primary-bg border border-action-primary-bg/30"
                        }`}
                      >
                        {t(
                          item.item_type === "phrase"
                            ? "learning:weakPoints.types.phraseShort"
                            : "learning:weakPoints.types.wordShort",
                        )}
                      </span>
                      {item.in_review_queue && (
                        <span className="px-2 py-0.5 rounded text-[10px] uppercase tracking-wider font-bold bg-status-warning-fg/15 text-status-warning-fg border border-status-warning-fg/30">
                          {t("learning:weakPoints.item.inReviewQueue")}
                        </span>
                      )}
                    </div>
                    <h2 className="text-lg md:text-xl font-serif font-bold text-text-primary break-words leading-tight">
                      {item.text}
                    </h2>
                    <div className="mt-1.5 flex items-center gap-2.5 text-[11px] md:text-xs text-text-secondary flex-wrap">
                      <span className="inline-flex items-center gap-1">
                        <Brain className="w-3.5 h-3.5" />
                        {t("learning:weakPoints.item.seen", {
                          count: item.encounter_count,
                          formattedCount: formatter.formatNumber(
                            item.encounter_count,
                          ),
                        })}
                      </span>
                      {item.last_seen_at && (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="w-3.5 h-3.5" />
                          {t("learning:weakPoints.item.last", {
                            date:
                              formatter.formatInstant(item.last_seen_at, {
                                dateStyle: "medium",
                              }) || t("learning:weakPoints.item.noDate"),
                          })}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="text-xs text-text-secondary text-end shrink-0 flex flex-col items-end gap-1">
                    <p className="font-mono">
                      {t("learning:weakPoints.item.reviews", {
                        count: formatter.formatNumber(item.review_count),
                      })}
                    </p>
                    {item.next_due_at && (
                      <p className="font-mono">
                        {t("learning:weakPoints.item.next", {
                          date:
                            formatter.formatInstant(item.next_due_at, {
                              dateStyle: "medium",
                            }) || t("learning:weakPoints.item.noDate"),
                        })}
                      </p>
                    )}
                    <span className="inline-flex items-center gap-1 text-[10px] text-text-secondary">
                      {t("learning:weakPoints.item.details")}
                      <ChevronDown
                        className={`w-3.5 h-3.5 transition-transform ${expandedItems.has(getItemKey(item)) ? "rotate-180" : ""}`}
                      />
                    </span>
                  </div>
                </div>

                {expandedItems.has(getItemKey(item)) && (
                  <>
                    {item.source_types.length > 0 && (
                      <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                        {item.source_types.map((source) => (
                          <span
                            key={`${item.text}:${source}`}
                            className="px-2 py-0.5 rounded-md text-[10px] uppercase tracking-wider bg-surface-raised border border-border text-text-secondary"
                          >
                            {source}
                          </span>
                        ))}
                      </div>
                    )}

                    {item.sample_contexts.length > 0 && (
                      <div className="mt-2 space-y-1.5">
                        {item.sample_contexts.map((ctx, idx) => {
                          const contextKey = `${item.text}:ctx:${idx}`;
                          const isExpanded = expandedContexts.has(contextKey);
                          const needsTruncation =
                            ctx.context_sentence.length > 200;
                          return (
                            <div
                              key={contextKey}
                              className="rounded-lg border border-border bg-surface-raised p-2.5"
                            >
                              <div className="text-[10px] uppercase tracking-widest text-text-muted mb-1 flex items-center gap-1.5 flex-wrap">
                                <BookOpen className="w-3 h-3" />
                                {ctx.source_type}
                              </div>
                              <p className="text-[13px] md:text-sm text-text-secondary leading-relaxed">
                                {!isExpanded && needsTruncation
                                  ? ctx.context_sentence.slice(0, 200) + "..."
                                  : ctx.context_sentence}
                                {needsTruncation && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onToggleContextExpanded(contextKey);
                                    }}
                                    className="ms-1 text-action-primary-bg hover:underline text-xs"
                                  >
                                    {t(
                                      isExpanded
                                        ? "learning:weakPoints.item.showLess"
                                        : "learning:weakPoints.item.showMore",
                                    )}
                                  </button>
                                )}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </article>
            ))}

            {displayLoadMoreError ? (
              <div
                role="alert"
                className="rounded-xl border border-status-error-fg/30 bg-status-error-fg/10 p-4 text-center text-sm text-status-error-fg"
              >
                <p>{displayLoadMoreError}</p>
                <button
                  type="button"
                  onClick={onLoadMore}
                  className="mt-2 rounded-lg border border-status-error-fg/40 px-3 py-2 font-semibold hover:bg-status-error-fg/10"
                >
                  {t("learning:weakPoints.tryAgain")}
                </button>
              </div>
            ) : null}

            {hasMore && !loadMoreError && (
              <div className="pt-3 flex justify-center">
                <button
                  onClick={onLoadMore}
                  disabled={loadingMore}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-surface-card border border-border text-text-primary hover:bg-surface-raisedHover hover:text-text-primary transition-colors disabled:opacity-60"
                >
                  {loadingMore ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ArrowDown className="w-4 h-4" />
                  )}
                  <span className="text-sm font-medium">
                    {t("learning:weakPoints.loadMore")}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};

export default WeakPointsView;
