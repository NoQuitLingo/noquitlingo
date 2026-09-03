import { useI18n } from "@lumoralingo/i18n/react";
import { useEffect, useRef, type ReactNode } from "react";
import { Loader2 } from "lucide-react";

import { BackIconButton } from "../../components/ui";
import { CoverCard, elevatedCardClass } from "./coverCard";
import type { CollectionRenderer } from "./collectionRenderers";
import type { SourceCard } from "./types";

function PaginatedGridFooter({
  error,
  hasMore,
  loading,
  onLoadMore,
}: {
  error: string | null;
  hasMore: boolean;
  loading: boolean;
  onLoadMore: () => void;
}) {
  const { t } = useI18n();
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasMore || loading || error) return;
    if (typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onLoadMore();
        }
      },
      { root: null, rootMargin: "560px 0px", threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [error, hasMore, loading, onLoadMore]);

  if (!hasMore && !loading && !error) return null;

  return (
    <div
      ref={sentinelRef}
      className="mt-8 flex min-h-12 items-center justify-center"
      data-testid="collection-source-grid-pagination"
    >
      {loading ? (
        <div
          aria-live="polite"
          className="inline-flex items-center gap-2 text-sm font-semibold text-text-muted"
          role="status"
        >
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("navigation:dashboard.source.loadingMore")}
        </div>
      ) : error ? (
        <div className="text-center">
          <p className="text-sm text-status-warning-fg">{error}</p>
          <button
            type="button"
            onClick={onLoadMore}
            className="mt-3 rounded-full border border-border-strong bg-surface-card px-4 py-2 text-xs font-semibold text-text-primary shadow-soft transition-colors hover:bg-surface-elevated"
          >
            {t("navigation:dashboard.actions.retryLoadingSources")}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={onLoadMore}
          className="rounded-full border border-border-strong bg-surface-card px-4 py-2 text-xs font-semibold text-text-primary shadow-soft transition-colors hover:bg-surface-elevated"
        >
          {t("navigation:dashboard.actions.loadMoreSources")}
        </button>
      )}
    </div>
  );
}

export function CollectionSourceGrid({
  collectionDescription,
  collectionTitle,
  emptyAction,
  emptyContent,
  error,
  hasMore = false,
  loadMoreError = null,
  loading,
  loadingMore = false,
  onBack,
  onLoadMore,
  onOpenSource,
  onRetry,
  renderer,
  renderCardActions,
  renderCardOverlay,
  sources,
  sourcesLoaded,
}: {
  collectionDescription?: string;
  collectionTitle: string;
  emptyAction?: { label: string; onClick: () => void };
  emptyContent?: ReactNode;
  error: string | null;
  hasMore?: boolean;
  loadMoreError?: string | null;
  loading: boolean;
  loadingMore?: boolean;
  onBack: () => void;
  onLoadMore?: () => void;
  onOpenSource: (source: SourceCard) => void;
  onRetry: () => void;
  renderer: CollectionRenderer;
  renderCardActions?: (source: SourceCard) => ReactNode;
  renderCardOverlay?: (source: SourceCard) => ReactNode;
  sources: SourceCard[];
  sourcesLoaded: boolean;
}) {
  const { t } = useI18n();
  const priorityCoverIndex = sources.findIndex((source) =>
    Boolean(source.coverImage),
  );

  return (
    <main className="relative z-10 mx-auto w-full max-w-6xl px-5 pb-12 pt-8 lg:px-10">
      <header className="mb-8">
        <div className="grid grid-cols-[2.5rem_minmax(0,1fr)] items-start gap-3 sm:gap-4">
          <BackIconButton
            label={t("navigation:dashboard.source.backToCollections")}
            onClick={onBack}
          />
          <h1 className="min-w-0 text-3xl font-bold tracking-tight text-text-primary lg:text-5xl">
            {collectionTitle}
          </h1>
        </div>
        {collectionDescription ? (
          <p className="mt-2 max-w-2xl text-text-muted">
            {collectionDescription}
          </p>
        ) : null}
      </header>

      {loading && !sourcesLoaded ? (
        <renderer.LoadingSkeleton />
      ) : error && !sourcesLoaded ? (
        <div className="rounded-2xl border border-border-default bg-surface-card/95 p-5 shadow-card backdrop-blur-xl sm:max-w-md">
          <p className="text-sm font-semibold text-text-primary">
            {t("navigation:dashboard.errors.sourcesTitle")}
          </p>
          <p className="mt-1 text-sm text-text-muted">{error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-4 rounded-full bg-action-primary-bg px-4 py-2 text-xs font-semibold text-text-inverse"
          >
            {t("navigation:dashboard.actions.retrySources")}
          </button>
        </div>
      ) : sources.length === 0 && emptyContent ? (
        emptyContent
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {sources.map((source, index) => {
            const isComicSource = source.sourceType === "comic";
            const cardActions = renderCardActions?.(source);
            const cardOverlay = renderCardOverlay?.(source);
            const sourceVisual = renderer.renderSourceCard ? (
              renderer.renderSourceCard({
                source,
                imagePriority:
                  index === priorityCoverIndex ? "high" : undefined,
              })
            ) : (
              <CoverCard
                item={source}
                imagePriority={
                  index === priorityCoverIndex ? "high" : undefined
                }
              />
            );
            const cardBody = (
              <>
                <div className="relative">
                  {sourceVisual}
                  {cardOverlay ? (
                    <div className="pointer-events-none absolute inset-0 z-10">
                      {cardOverlay}
                    </div>
                  ) : null}
                </div>
                <div
                  className={`mt-3 min-h-[60px] [@media(max-width:360px)]:min-h-[72px] ${isComicSource ? "sm:min-h-[60px]" : "sm:min-h-[44px]"}`}
                >
                  <p
                    className={`line-clamp-2 text-xs font-bold leading-snug text-text-primary [@media(max-width:360px)]:line-clamp-3 [@media(max-width:360px)]:text-[11px] sm:text-sm ${isComicSource ? "sm:line-clamp-2" : "sm:line-clamp-1"}`}
                  >
                    {source.title}
                  </p>
                  <p className="line-clamp-1 text-[11px] text-text-muted [@media(max-width:360px)]:hidden sm:text-xs">
                    {source.subtitle}
                  </p>
                  {source.isProblem ? (
                    <p className="mt-1 line-clamp-2 text-[11px] text-status-warning-fg">
                      {source.problemDetail ||
                        t("navigation:dashboard.errors.archiveUnreadable")}
                    </p>
                  ) : null}
                </div>
              </>
            );

            return source.isProblem ? (
              <div
                key={source.id}
                className="group relative text-left opacity-90"
                title={isComicSource ? source.title : undefined}
              >
                {cardBody}
                {cardActions ? (
                  <div className="absolute right-2 top-2 z-20">
                    {cardActions}
                  </div>
                ) : null}
              </div>
            ) : (
              <div key={source.id} className="group relative text-left">
                <button
                  type="button"
                  onClick={() => onOpenSource(source)}
                  className="w-full text-left"
                  title={isComicSource ? source.title : undefined}
                >
                  {cardBody}
                </button>
                {cardActions ? (
                  <div className="absolute right-2 top-2 z-20">
                    {cardActions}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {onLoadMore && sourcesLoaded && sources.length > 0 ? (
        <PaginatedGridFooter
          error={loadMoreError}
          hasMore={hasMore}
          loading={loadingMore}
          onLoadMore={onLoadMore}
        />
      ) : null}

      {!loading && sourcesLoaded && sources.length === 0 && !emptyContent ? (
        <div className={`${elevatedCardClass} max-w-xl rounded-[2rem] p-6`}>
          <p className="text-base font-bold text-text-primary">
            {t("navigation:dashboard.source.noneTitle")}
          </p>
          <p className="mt-2 text-sm leading-relaxed text-text-muted">
            {t("navigation:dashboard.source.noneMessage")}
          </p>
          {emptyAction ? (
            <button
              type="button"
              onClick={emptyAction.onClick}
              className="mt-4 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
            >
              {emptyAction.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </main>
  );
}
