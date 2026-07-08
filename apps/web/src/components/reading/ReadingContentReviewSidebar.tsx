import { CheckCircle2, Loader2, RotateCcw, Trash2, X } from "lucide-react";

import type { ReadingLookupItem } from "./markerMode";
import { READING_REVIEW_SIDEBAR_Z_CLASS } from "./reviewState";

type ReadingContentReviewSidebarProps = {
  isReviewSessionLoading: boolean;
  isReviewSubmitting: boolean;
  isMobileOpen: boolean;
  reviewSessionId: number | string | null;
  reviewSignalCount: number;
  title: string;
  orderedLookupItems: ReadingLookupItem[];
  onAbandon: () => void;
  onClearAll: () => void;
  onComplete: () => void;
  onJumpToSentence: (sentenceIndex: number) => void;
  onMobileOpenChange: (open: boolean) => void;
  onRemoveLookupItem: (item: ReadingLookupItem) => void;
};

export function ReadingContentReviewSidebar({
  isReviewSessionLoading,
  isReviewSubmitting,
  isMobileOpen,
  reviewSessionId,
  reviewSignalCount,
  title,
  orderedLookupItems,
  onAbandon,
  onClearAll,
  onComplete,
  onJumpToSentence,
  onMobileOpenChange,
  onRemoveLookupItem,
}: ReadingContentReviewSidebarProps) {
  const actionsDisabled =
    reviewSessionId === null || isReviewSessionLoading || isReviewSubmitting;

  return (
    <>
      {!isMobileOpen ? (
        <button
          type="button"
          aria-expanded={false}
          onClick={() => onMobileOpenChange(true)}
          className={`fixed inset-x-3 bottom-[calc(var(--app-mobile-bottom-nav-height,0px)+0.75rem+env(safe-area-inset-bottom,0px))] ${READING_REVIEW_SIDEBAR_Z_CLASS} flex items-center justify-between gap-3 rounded-t-2xl border border-border border-b-0 bg-surface-card/95 px-4 py-3 text-left shadow-lg backdrop-blur-xl lg:hidden`}
        >
          <span className="min-w-0">
            <span className="block text-xs font-semibold uppercase tracking-[0.18em] text-text-muted">
              Open article review panel
            </span>
            <span className="mt-1 block truncate text-sm font-semibold text-text-primary">
              {title}
            </span>
          </span>
          <span className="shrink-0 rounded-xl border border-border bg-surface-canvas/80 px-3 py-2 text-xs font-semibold text-text-secondary">
            {reviewSignalCount} unclear
          </span>
        </button>
      ) : null}

      <aside
        aria-label="Article review session"
        className={`fixed inset-x-0 bottom-[calc(var(--app-mobile-bottom-nav-height,0px)+env(safe-area-inset-bottom,0px))] ${READING_REVIEW_SIDEBAR_Z_CLASS} flex max-h-[min(78vh,42rem)] flex-col overflow-hidden rounded-t-3xl border border-x-0 border-b-0 border-border bg-surface-card/95 shadow-xl backdrop-blur-xl transition-transform duration-200 ${
          isMobileOpen
            ? "translate-y-0"
            : "pointer-events-none translate-y-[calc(100%+1rem)]"
        } lg:inset-x-auto lg:right-0 lg:top-[calc(var(--lumoralingo-titlebar-height,0px)+5rem)] lg:bottom-4 lg:max-h-none lg:w-[21rem] lg:translate-y-0 lg:rounded-l-2xl lg:border-y lg:border-r-0 lg:pointer-events-auto lg:shadow-xl xl:w-[23rem]`}
      >
        <div className="border-b border-border p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] uppercase tracking-[0.28em] text-text-muted">
                Article Review
              </div>
              <h2 className="mt-2 truncate text-lg font-semibold text-text-primary">
                {title}
              </h2>
            </div>
            <div className="rounded-xl border border-border bg-surface-canvas/70 px-3 py-2 text-right">
              <div className="text-[10px] uppercase tracking-[0.2em] text-text-muted">
                Unclear
              </div>
              <div className="mt-1 text-2xl font-semibold text-text-primary">
                {reviewSignalCount}
              </div>
            </div>
            <button
              type="button"
              aria-label="Close article review panel"
              onClick={() => onMobileOpenChange(false)}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-surface-canvas/80 text-text-muted transition-colors hover:text-text-primary lg:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-3 text-xs leading-5 text-text-secondary">
            Session only. Click unclear words or collocations to collect them
            here.
          </p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-text-primary">
              Unclear words and phrases
            </h3>
            <button
              type="button"
              onClick={onClearAll}
              disabled={orderedLookupItems.length === 0 || actionsDisabled}
              className="inline-flex items-center gap-1 text-xs font-semibold text-action-primary-bg transition-colors hover:text-status-error-fg disabled:cursor-not-allowed disabled:text-text-muted"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear all
            </button>
          </div>

          {orderedLookupItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-surface-canvas/50 p-4 text-sm leading-6 text-text-muted">
              Nothing collected yet. Click a word or phrase in the article to add
              it here and open the lookup popup.
            </div>
          ) : (
            <div className="space-y-2">
              {orderedLookupItems.map((item) => (
                <div
                  key={item.key}
                  role="button"
                  tabIndex={0}
                  onClick={() => onJumpToSentence(item.sentenceIndex)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onJumpToSentence(item.sentenceIndex);
                    }
                  }}
                  className="w-full rounded-xl border border-border bg-surface-canvas/65 p-3 text-left transition-colors hover:border-action-primary-bg/35 hover:bg-surface-raised"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-text-primary">
                        {item.text}
                      </div>
                      <div className="mt-1 text-[11px] uppercase tracking-[0.16em] text-text-muted">
                        {item.text.includes(" ") ? "phrase" : "word"} ·
                        sentence {item.sentenceIndex + 1}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onRemoveLookupItem(item);
                      }}
                      disabled={actionsDisabled}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-card hover:text-status-error-fg"
                      title="Remove from this review"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <p className="mt-2 line-clamp-2 text-xs leading-5 text-text-secondary">
                    {item.sentence || "No sentence context"}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border-t border-border bg-surface-card/95 p-4">
          <div className="mb-3 rounded-xl border border-border bg-surface-canvas/70 px-3 py-3 text-xs text-text-secondary">
            {isReviewSessionLoading ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Starting review session...
              </span>
            ) : reviewSessionId ? (
              <span>Review session #{reviewSessionId} is active.</span>
            ) : (
              <span>
                Session unavailable. Reload this review if actions stay
                disabled.
              </span>
            )}
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={onComplete}
              disabled={actionsDisabled}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-action-primary-bg px-4 py-3 text-xs font-semibold uppercase tracking-[0.16em] text-text-inverse transition-colors hover:bg-action-primary-bg/90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isReviewSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              Complete & Next
            </button>
            <button
              type="button"
              onClick={onAbandon}
              disabled={actionsDisabled}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-surface-canvas/75 px-4 py-3 text-xs font-semibold uppercase tracking-[0.16em] text-text-secondary transition-colors hover:border-status-error-fg/40 hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RotateCcw className="h-4 w-4" />
              Abandon
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
