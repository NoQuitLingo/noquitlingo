import { ArrowLeft, ListChecks, Trash2 } from "lucide-react";
import {
  getDesktopLookupTriggerStyle,
  READING_LOOKUP_DESKTOP_PANEL_TOP_CLASS,
} from "./desktopInsets";
import type { ReadingLookupItem } from "./markerMode";
import {
  READING_LOOKUP_BACKDROP_Z_CLASS,
  READING_LOOKUP_PANEL_Z_CLASS,
} from "./reviewState";

const LOOKUP_SCOPE_DESCRIPTION =
  "Only words and phrases you look up in this chapter appear here. Automatic collocations and highlights from other materials are not lookup history.";
const EMPTY_LOOKUP_MESSAGE =
  "No lookups yet. Select a word or phrase to add it here.";

type ReadingLookupPanelProps = {
  isDesktopOpen: boolean;
  isMobileOpen: boolean;
  lookupItems: ReadingLookupItem[];
  orderedLookupItems: ReadingLookupItem[];
  lookupCountHint?: number;
  lookupCountCapped?: boolean;
  isLoading?: boolean;
  hasMore?: boolean;
  loadFailed?: boolean;
  onLoadMore?: () => void;
  onRetry?: () => void;
  onCloseDesktop: () => void;
  onCloseMobile: () => void;
  onJumpToSentence: (sentenceIndex: number) => void;
  onOpenDesktop: () => void;
  onOpenMobile: () => void;
  onRemoveLookupItem: (item: ReadingLookupItem) => void;
};

export function ReadingLookupPanel({
  isDesktopOpen,
  isMobileOpen,
  lookupItems,
  orderedLookupItems,
  lookupCountHint = 0,
  lookupCountCapped = false,
  isLoading = false,
  hasMore = false,
  loadFailed = false,
  onLoadMore,
  onRetry,
  onCloseDesktop,
  onCloseMobile,
  onJumpToSentence,
  onOpenDesktop,
  onOpenMobile,
  onRemoveLookupItem,
}: ReadingLookupPanelProps) {
  const lookupCount = Math.max(lookupItems.length, lookupCountHint);
  const lookupCountLabel = lookupCountCapped
    ? `${lookupCount}+`
    : String(lookupCount);
  return (
    <>
      {!isDesktopOpen ? (
        <button
          onClick={onOpenDesktop}
          className={`hidden lg:flex fixed right-0 -translate-y-1/2 ${READING_LOOKUP_PANEL_Z_CLASS} flex-col items-center gap-1 rounded-l-2xl border border-r-0 border-border bg-surface-card/95 px-2 py-2 text-[10px] text-text-secondary shadow-lg backdrop-blur-sm hover:text-text-primary hover:bg-surface-raised transition-colors`}
          style={getDesktopLookupTriggerStyle()}
          title="Expand lookup list"
        >
          <ListChecks className="w-4 h-4" />
          <ArrowLeft className="w-4 h-4" />
        </button>
      ) : null}

      {isDesktopOpen ? (
        <aside
          className={`hidden lg:flex fixed right-0 ${READING_LOOKUP_DESKTOP_PANEL_TOP_CLASS} bottom-4 ${READING_LOOKUP_PANEL_Z_CLASS} w-80 rounded-l-2xl border border-r-0 border-border bg-surface-card/95 shadow-2xl backdrop-blur-xl flex-col overflow-hidden`}
        >
          <div className="p-3 border-b border-border flex items-center justify-between">
            <div className="text-xs uppercase tracking-widest text-text-muted font-mono">
              Reading Lookups
            </div>
            <button
              onClick={onCloseDesktop}
              className="inline-flex items-center justify-center rounded border border-border h-7 w-7 text-text-muted hover:text-text-primary hover:bg-surface-raised transition-colors"
              title="Collapse lookups"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-3 overflow-y-auto space-y-3">
            <div className="text-[11px] text-text-muted leading-relaxed">
              {LOOKUP_SCOPE_DESCRIPTION} Select a card to jump back to the
              sentence.
            </div>
            <section>
              <div className="text-[11px] text-text-muted uppercase tracking-wider mb-2">
                Lookups ({lookupCountLabel})
              </div>
              {!isLoading && lookupItems.length === 0 ? (
                <div className="text-xs text-text-muted">
                  {loadFailed
                    ? "Could not load lookup history right now."
                    : EMPTY_LOOKUP_MESSAGE}
                </div>
              ) : null}
              {orderedLookupItems.map((item) => (
                <LookupCard
                  key={item.key}
                  item={item}
                  showCount
                  onJumpToSentence={onJumpToSentence}
                  onRemoveLookupItem={onRemoveLookupItem}
                />
              ))}
              <LookupLoadControl
                isLoading={isLoading}
                hasMore={hasMore}
                loadFailed={loadFailed}
                onLoadMore={onLoadMore}
                onRetry={onRetry}
              />
            </section>
          </div>
        </aside>
      ) : null}

      <button
        onClick={onOpenMobile}
        className={`lg:hidden fixed right-0 top-1/2 -translate-y-1/2 ${READING_LOOKUP_PANEL_Z_CLASS} inline-flex flex-col items-center gap-1 rounded-l-2xl border border-r-0 border-border bg-surface-card/95 px-2 py-2 text-[10px] text-text-secondary shadow-lg backdrop-blur-sm transition-all ${
          isMobileOpen ? "opacity-0 pointer-events-none" : "opacity-100"
        }`}
        title="Open lookups"
      >
        <ListChecks className="w-4 h-4" />
        <ArrowLeft className="w-4 h-4" />
      </button>

      {isMobileOpen ? (
        <button
          className={`lg:hidden fixed inset-0 ${READING_LOOKUP_BACKDROP_Z_CLASS} bg-text-primary/20`}
          onClick={onCloseMobile}
          aria-label="Close lookups"
        />
      ) : null}

      <aside
        className={`lg:hidden fixed inset-x-0 bottom-0 ${READING_LOOKUP_PANEL_Z_CLASS} max-h-[80vh] rounded-t-2xl border-x border-t border-border bg-surface-card/95 shadow-2xl backdrop-blur-xl flex flex-col overflow-hidden transition-transform ${
          isMobileOpen
            ? "translate-y-0"
            : "translate-y-[110%] pointer-events-none"
        }`}
      >
        <div className="p-3 border-b border-border flex items-center justify-between">
          <div className="text-xs uppercase tracking-widest text-text-muted font-mono">
            Reading Lookups
          </div>
          <button
            onClick={onCloseMobile}
            className="text-text-muted hover:text-text-primary"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
        </div>
        <div className="p-3 space-y-3 overflow-y-auto min-h-0 pb-5">
          <div className="text-xs text-text-muted">
            Lookups: {lookupCountLabel}
          </div>
          <div className="text-[11px] text-text-muted leading-relaxed">
            {LOOKUP_SCOPE_DESCRIPTION} Select an item to jump.
          </div>

          <section className="space-y-2 pr-1">
            <div className="text-[11px] text-text-muted uppercase tracking-wider">
              Lookups
            </div>
            {orderedLookupItems.map((item) => (
              <LookupCard
                key={item.key}
                item={item}
                onJumpToSentence={(sentenceIndex) => {
                  onJumpToSentence(sentenceIndex);
                  onCloseMobile();
                }}
                onRemoveLookupItem={onRemoveLookupItem}
              />
            ))}
            {!isLoading && lookupItems.length === 0 ? (
              <div className="text-xs text-text-muted">
                {loadFailed
                  ? "Could not load lookup history right now."
                  : EMPTY_LOOKUP_MESSAGE}
              </div>
            ) : null}
            <LookupLoadControl
              isLoading={isLoading}
              hasMore={hasMore}
              loadFailed={loadFailed}
              onLoadMore={onLoadMore}
              onRetry={onRetry}
            />
          </section>
        </div>
      </aside>
    </>
  );
}

function LookupLoadControl({
  isLoading,
  hasMore,
  loadFailed,
  onLoadMore,
  onRetry,
}: {
  isLoading: boolean;
  hasMore: boolean;
  loadFailed: boolean;
  onLoadMore?: () => void;
  onRetry?: () => void;
}) {
  if (isLoading) {
    return <div className="py-2 text-xs text-text-muted">Loading…</div>;
  }
  if (loadFailed) {
    return (
      <button
        type="button"
        onClick={onRetry}
        className="mt-2 w-full rounded-lg border border-border px-3 py-2 text-xs text-text-secondary hover:bg-surface-raised"
      >
        Retry
      </button>
    );
  }
  if (!hasMore) return null;
  return (
    <button
      type="button"
      onClick={onLoadMore}
      className="mt-2 w-full rounded-lg border border-border px-3 py-2 text-xs text-text-secondary hover:bg-surface-raised"
    >
      Load more
    </button>
  );
}

function LookupCard({
  item,
  showCount = false,
  onJumpToSentence,
  onRemoveLookupItem,
}: {
  item: ReadingLookupItem;
  showCount?: boolean;
  onJumpToSentence: (sentenceIndex: number) => void;
  onRemoveLookupItem: (item: ReadingLookupItem) => void;
}) {
  return (
    <div
      className="rounded-lg border border-border bg-surface-card p-2 cursor-pointer hover:border-action-primary-bg/40"
      onClick={() => onJumpToSentence(item.sentenceIndex)}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-text-primary font-medium truncate">
          {item.text}
        </span>
        <button
          onClick={(event) => {
            event.stopPropagation();
            onRemoveLookupItem(item);
          }}
          className="text-text-muted hover:text-status-error-fg transition-colors"
          title="Delete lookup"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="mt-1 text-[10px] text-text-muted line-clamp-2">
        {item.sentence || "(No sentence context)"}
      </div>
      {showCount ? (
        <div className="mt-1 text-[10px] text-text-muted">
          #{item.sentenceIndex + 1} · {item.count > 1 ? `x${item.count}` : "x1"}
        </div>
      ) : null}
    </div>
  );
}
