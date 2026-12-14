import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronRight,
  Search,
  BookOpen,
  Headphones,
  Library,
  LayoutList,
  List,
  Loader2,
  X,
} from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  useReviewBrowseReadModel,
  type ReviewBrowseLocation,
} from "@lumoralingo/shared";
import type {
  ReviewWorkspaceScope,
  ReviewWorkspaceBook,
  ReviewWorkspaceSource,
  ReviewWorkspaceUnit,
  ReviewWorkspaceEntry,
} from "@lumoralingo/api";
import {
  MEDIA_LIST_ROW_DIVIDER_CLASS,
  MEDIA_LIST_ROW_SPACING_CLASS,
  MEDIA_LIST_ROW_SURFACE_CLASS,
} from "../../components/ui/mediaListRowStyles";
import { getWebClientCache } from "../../lib/webClientCache";
import { CoverArtwork } from "../navDashboard/coverCard";

const browseButtonStyle =
  "relative before:absolute before:inset-x-0 before:-inset-y-1.5 inline-flex h-8 shrink-0 items-center justify-center gap-2 rounded-lg px-[18px] text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-border-focus";
export const browseButton = `${browseButtonStyle} disabled:opacity-40`;
export function BrowseMore({
  root,
  hasMore,
  loading,
  onMore,
}: {
  root?: RefObject<HTMLElement | null>;
  hasMore: boolean;
  loading: boolean;
  onMore: () => void;
}) {
  const target = useRef<HTMLButtonElement>(null);
  const { t } = useI18n();
  useEffect(() => {
    if (!hasMore || loading || !target.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) onMore();
      },
      { root: root?.current ?? null, rootMargin: "100px" },
    );
    observer.observe(target.current);
    return () => observer.disconnect();
  }, [hasMore, loading, onMore, root]);
  return hasMore ? (
    <button
      ref={target}
      type="button"
      disabled={loading}
      aria-busy={loading || undefined}
      aria-label={loading ? t("common:status.loading") : undefined}
      onClick={onMore}
      className={`${browseButton} my-4 w-full text-text-muted`}
    >
      {loading ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        t("learning:reviewWorkspace.loadMore")
      )}
    </button>
  ) : null;
}
export function ReviewBrowseToolbar({
  value,
  onChange,
  onReview,
  launching,
  eligibilityPending,
  count,
  entryCount,
  onChooseSource,
}: {
  value: ReviewBrowseLocation;
  onChange: (value: ReviewBrowseLocation) => void;
  onReview: () => void;
  launching: boolean;
  eligibilityPending?: boolean;
  count?: number;
  entryCount?: number;
  onChooseSource?: () => void;
}) {
  const { t } = useI18n();
  const [searching, setSearching] = useState(false);
  const searchVisible = searching || Boolean(value.query);
  const search = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  // Keep appearance stable while eligibility is unresolved, but never use the
  // last count as authorization to start a Review.
  const [confirmedCount, setConfirmedCount] = useState<number>();
  if (!eligibilityPending && count !== undefined && count !== confirmedCount)
    setConfirmedCount(count);
  const visiblyEligible = Boolean(eligibilityPending ? confirmedCount : count);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (!search.current?.contains(event.target as Node)) setSearching(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  return (
    <div className="flex min-w-0 items-center gap-3 py-4">
      {onChooseSource ? (
        <button
          className={`${browseButton} px-2 md:hidden`}
          onClick={onChooseSource}
          aria-label={t("learning:reviewWorkspace.chooseSource")}
        >
          <Library className="h-4 w-4" />
        </button>
      ) : null}
      <div
        ref={search}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setSearching(false);
        }}
        className={`flex h-8 min-w-0 flex-1 items-center rounded-lg ${searchVisible ? "border border-border-default bg-surface-card" : ""}`}
      >
        <button
          ref={searchButton}
          type="button"
          className="relative before:absolute before:-inset-1.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
          onClick={() => {
            setSearching(true);
            searchInput.current?.focus();
          }}
          aria-label={t("learning:reviewWorkspace.search")}
          aria-expanded={searchVisible}
        >
          <Search
            className={`h-4 w-4 ${value.query ? "text-action-primary-bg" : "text-text-muted"}`}
          />
        </button>
        {searchVisible ? (
          <input
            ref={searchInput}
            autoFocus={searching}
            className="min-w-0 flex-1 bg-transparent pe-2 text-sm outline-none"
            aria-label={t("learning:reviewWorkspace.search")}
            placeholder={t("learning:reviewWorkspace.search")}
            value={value.query}
            maxLength={200}
            onChange={(event) =>
              onChange({ ...value, query: event.target.value })
            }
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                setSearching(false);
                searchButton.current?.focus();
              }
            }}
          />
        ) : null}
        {value.query ? (
          <button
            type="button"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted hover:text-text-primary focus-visible:outline-border-focus"
            aria-label={t("common:actions.clear")}
            onClick={() => {
              onChange({ ...value, query: "" });
              setSearching(false);
              searchButton.current?.focus();
            }}
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      {entryCount !== undefined && entryCount > 0 ? (
        <span
          data-review-result-count
          className="hidden shrink-0 text-xs text-text-muted sm:inline"
        >
          {t("learning:reviewWorkspace.entries", { count: entryCount })}
        </span>
      ) : null}
      <div
        className={`${searching ? "hidden sm:flex" : "flex"} h-8 shrink-0 rounded-lg border border-border-default bg-surface-raised p-0.5`}
      >
        {(["context", "compact"] as const).map((density) => {
          const selected = value.density === density;
          const Icon = density === "context" ? LayoutList : List;
          const label = t(`learning:reviewWorkspace.${density}`);
          return (
            <button
              key={density}
              type="button"
              onClick={() => onChange({ ...value, density })}
              aria-label={label}
              title={label}
              aria-pressed={selected}
              className={`relative before:absolute before:inset-x-0 before:-inset-y-2 inline-flex w-11 items-center justify-center rounded-[5px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-border-focus ${selected ? "bg-text-primary/10 text-text-primary" : "text-text-muted hover:bg-text-primary/5"}`}
            >
              <Icon
                className="h-[18px] w-[18px]"
                strokeWidth={selected ? 2 : 1.75}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>
      <button
        type="button"
        onClick={onReview}
        disabled={launching || eligibilityPending || !count}
        aria-busy={launching || undefined}
        className={`${browseButtonStyle} !px-3 sm:!px-[18px] bg-action-primary-bg text-text-inverse ${visiblyEligible ? "" : "opacity-40"}`}
        aria-label={t("learning:reviewWorkspace.reviewScope")}
      >
        <span className={launching ? "invisible" : undefined}>
          {t("learning:reviewWorkspace.review")}
        </span>
        {launching ? (
          <span
            className="absolute inset-0 grid place-items-center"
            aria-hidden="true"
          >
            <Loader2 className="h-4 w-4 motion-safe:animate-spin" />
          </span>
        ) : null}
      </button>
    </div>
  );
}
export function ReviewSourceCard({
  source,
  category,
  selected,
  onSelect,
  covers = [],
}: {
  source: ReviewWorkspaceSource | null;
  category: "reading" | "podcast";
  selected: boolean;
  onSelect: () => void;
  covers?: string[];
}) {
  const { t } = useI18n();
  const [tooltip, setTooltip] = useState<DOMRect | null>(null);
  const label =
    source?.material_status === "unresolved"
      ? t("learning:reviewWorkspace.unresolvedTitle")
      : (source?.title ?? t("learning:reviewWorkspace.allSources"));
  return (
    <>
      <button
        type="button"
        onKeyDown={(event) => {
          if (event.key === "Escape") setTooltip(null);
        }}
        onClick={onSelect}
        onPointerEnter={(event) =>
          setTooltip(event.currentTarget.getBoundingClientRect())
        }
        onPointerLeave={() => setTooltip(null)}
        onFocus={(event) =>
          setTooltip(event.currentTarget.getBoundingClientRect())
        }
        onBlur={() => setTooltip(null)}
        aria-label={label}
        data-review-source={source?.id ?? "all"}
        aria-pressed={selected}
        className={`relative flex w-[116px] items-center justify-center rounded-lg p-[6px] ${category === "reading" ? "h-[158px]" : "h-[116px]"} ${selected ? "bg-action-primary-bg/15 ring-2 ring-action-primary-bg" : "hover:bg-surface-raised"}`}
      >
        {!source && covers.length ? (
          <div
            className={`relative grid w-[104px] grid-cols-2 gap-0.5 overflow-hidden rounded ${category === "reading" ? "h-[146px]" : "h-[104px]"}`}
          >
            {covers.slice(0, 4).map((src, index) => (
              <CoverArtwork
                key={`${src}:${index}`}
                src={src}
                alt=""
                className="h-full min-h-0 w-full object-cover"
              />
            ))}
            <span className="absolute inset-x-0 bottom-0 bg-surface-card/90 p-2 text-xs font-semibold text-text-primary">
              {label}
            </span>
          </div>
        ) : source?.cover_url ? (
          <CoverArtwork
            src={source.cover_url}
            alt=""
            className={`w-[104px] rounded object-cover ${category === "reading" ? "h-[146px]" : "h-[104px]"}`}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 overflow-hidden rounded bg-surface-raised p-2 text-text-secondary">
            {source ? (
              category === "reading" ? (
                <BookOpen />
              ) : (
                <Headphones />
              )
            ) : (
              <Library />
            )}
            <span className="line-clamp-3 text-xs">{label}</span>
          </div>
        )}
      </button>
      {tooltip
        ? createPortal(
            <div
              role="tooltip"
              className="pointer-events-none fixed z-[100] max-w-[220px] rounded-lg border border-border-default bg-surface-card px-3 py-2 text-sm text-text-primary shadow-lg"
              style={{
                left: Math.min(tooltip.right + 12, window.innerWidth - 232),
                top: Math.max(
                  8,
                  Math.min(tooltip.top + 24, window.innerHeight - 96),
                ),
              }}
            >
              {label}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

const reviewRowClass = `${MEDIA_LIST_ROW_DIVIDER_CLASS} transition-colors ${MEDIA_LIST_ROW_SURFACE_CLASS}`;

export function ReviewBookGroup({
  book,
  category,
  children,
  disabled,
  expanded,
  onExpand,
}: {
  book: ReviewWorkspaceBook;
  category: ReviewWorkspaceScope["category"];
  children: ReactNode;
  disabled: boolean;
  expanded: boolean;
  onExpand: () => void;
}) {
  const { t } = useI18n();
  const content = useId();
  const isReading = category === "reading";
  // Give the cover more room without increasing the Reading row height.
  const rowSpacing = isReading
    ? `gap-3 px-5 ${book.cover_url ? "py-2" : "py-5"}`
    : MEDIA_LIST_ROW_SPACING_CLASS;
  const title =
    book.material_status === "unresolved"
      ? t("learning:reviewWorkspace.unresolvedTitle")
      : book.title;
  return (
    <section>
      <h2 data-review-unit={book.id}>
        <button
          type="button"
          data-review-open={book.id}
          aria-expanded={expanded}
          aria-controls={content}
          disabled={disabled}
          onClick={onExpand}
          className={`${reviewRowClass} flex w-full items-center text-start font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus ${rowSpacing}`}
        >
          {book.cover_url ? (
            <CoverArtwork
              src={book.cover_url}
              alt=""
              className={`w-12 shrink-0 rounded object-cover ${isReading ? "h-[72px]" : "h-12"}`}
            />
          ) : null}
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <span className="shrink-0 text-xs font-normal text-text-muted">
            {t("learning:reviewWorkspace.entries", { count: book.entry_count })}
          </span>
          {expanded ? (
            <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0" />
          ) : (
            <ChevronRight
              aria-hidden="true"
              className="h-4 w-4 shrink-0 rtl:rotate-180"
            />
          )}
        </button>
      </h2>
      <div id={content} hidden={!expanded} className="ms-5">
        {expanded ? children : null}
      </div>
    </section>
  );
}
export function ReviewUnitCard({
  unit,
  sourceMaterialStatus,
  scope,
  density,
  disabled = false,
  expanded: requestedExpanded,
  onExpand,
  onOpen,
  onSource,
}: {
  unit: ReviewWorkspaceUnit;
  sourceMaterialStatus?: ReviewWorkspaceSource["material_status"];
  scope: ReviewWorkspaceScope;
  density: ReviewBrowseLocation["density"];
  disabled?: boolean;
  expanded: boolean;
  onExpand?: () => void;
  onOpen: (entry?: ReviewWorkspaceEntry) => void;
  onSource?: () => void;
}) {
  const { t } = useI18n();
  const isPodcast = scope.category === "podcast";
  const unresolved = unit.material_status === "unresolved";
  // A saved checkpoint can predate direct navigation on Desktop.
  const expanded = onExpand !== undefined && requestedExpanded;
  // The paginated directory may not have loaded the neutral Source yet.
  const unresolvedSource =
    sourceMaterialStatus === "unresolved" ||
    (sourceMaterialStatus === undefined &&
      unit.source_id === "historical:reading");
  const title = unresolved
    ? t("learning:reviewWorkspace.unresolvedTitle")
    : unit.title;
  const count = (
    <span className="mt-1 block text-xs font-normal text-text-muted">
      {t("learning:reviewWorkspace.entries", { count: unit.entry_count })}
    </span>
  );
  const entries = useReviewBrowseReadModel({
    cache: getWebClientCache(),
    view: "entries",
    scope: { ...scope, unit_id: unit.id },
    enabled: expanded,
    active: !disabled,
  });
  return (
    <section
      data-review-unit={unit.id}
      className={expanded ? MEDIA_LIST_ROW_DIVIDER_CLASS : reviewRowClass}
    >
      <div
        className={`flex items-start ${isPodcast ? `${MEDIA_LIST_ROW_SPACING_CLASS} sm:items-center` : "gap-3 p-4"}`}
      >
        {onSource && unit.cover_url ? (
          <CoverArtwork
            src={unit.cover_url}
            alt=""
            className={`shrink-0 rounded object-cover ${isPodcast ? "h-12 w-12" : "h-14 w-10"}`}
          />
        ) : null}
        <div className="min-w-0 flex-1">
          {onSource ? (
            <button
              onClick={onSource}
              disabled={disabled}
              className="mb-1 max-w-full truncate text-start text-xs text-text-muted hover:text-action-primary-bg"
            >
              {unresolvedSource
                ? t("learning:reviewWorkspace.unresolvedTitle")
                : unit.source_title}
            </button>
          ) : null}
          <button
            data-review-open={unit.id}
            onClick={unresolved ? onExpand : () => onOpen()}
            disabled={disabled}
            aria-expanded={unresolved ? expanded : undefined}
            className={`block text-start text-base font-semibold leading-6 text-text-primary hover:text-action-primary-bg ${onExpand ? "" : "w-full"}`}
          >
            {title}
            {!onExpand ? count : null}
          </button>
          {onExpand ? count : null}
          {unresolved ? (
            <p className="mt-2 text-sm leading-6 text-text-secondary">
              {t("learning:reviewWorkspace.unresolvedMessage")}
            </p>
          ) : null}
        </div>
        {onExpand ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={onExpand}
            disabled={disabled}
            aria-label={t("learning:reviewWorkspace.agendaForChapter", {
              title,
            })}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-surface-raised"
          >
            {expanded ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4 rtl:rotate-180" />
            )}
          </button>
        ) : null}
      </div>
      {density === "context" && !expanded && unit.preview ? (
        <button
          onClick={unresolved ? onExpand : () => onOpen()}
          disabled={disabled}
          className={`block w-full text-start ${isPodcast ? "px-1.5 pb-2" : "px-4 pb-4"}`}
        >
          <p
            dir="auto"
            className="line-clamp-2 font-serif text-sm leading-6 text-text-secondary"
          >
            {unit.preview}
          </p>
        </button>
      ) : null}
      {expanded ? (
        <div className="border-t border-border-subtle px-4 py-2">
          {entries.data.items.map((entry) => {
            const evidenceOnly =
              unresolved || entry.material_status === "unresolved";
            const Row = evidenceOnly ? "div" : "button";
            return (
              <Row
                key={entry.id}
                data-review-open={evidenceOnly ? undefined : entry.id}
                onClick={evidenceOnly ? undefined : () => onOpen(entry)}
                disabled={evidenceOnly ? undefined : disabled}
                className={`block w-full border-b border-border-subtle py-3 text-start last:border-0 ${evidenceOnly ? "" : "hover:text-action-primary-bg"}`}
              >
                <span dir="auto" className="font-medium">
                  {entry.text}
                </span>
                {(evidenceOnly || density === "context") &&
                entry.context !== entry.text ? (
                  <p
                    dir="auto"
                    className={`mt-1 font-serif text-sm leading-6 text-text-secondary ${evidenceOnly ? "" : "line-clamp-2"}`}
                  >
                    {entry.context}
                  </p>
                ) : null}
              </Row>
            );
          })}
          {!disabled && entries.data.error ? (
            <button
              onClick={() => void entries.actions.refresh()}
              className={browseButton}
            >
              {t("common:actions.retry")}
            </button>
          ) : null}
          <BrowseMore
            hasMore={!disabled && entries.data.hasMore}
            loading={entries.data.isLoading || entries.data.isRefreshing}
            onMore={entries.actions.loadMore}
          />
        </div>
      ) : null}
    </section>
  );
}
