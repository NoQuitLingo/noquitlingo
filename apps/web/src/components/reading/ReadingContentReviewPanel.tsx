import { CheckCircle2, Loader2, RotateCcw } from "lucide-react";
import { READING_REVIEW_PANEL_Z_CLASS } from "./reviewState";

type ReadingContentReviewPanelProps = {
  isReviewSessionLoading: boolean;
  isReviewSubmitting: boolean;
  reviewSessionId: number | null;
  reviewSignalCount: number;
  title: string;
  onAbandon: () => void;
  onComplete: () => void;
};

export function ReadingContentReviewPanel({
  isReviewSessionLoading,
  isReviewSubmitting,
  reviewSessionId,
  reviewSignalCount,
  title,
  onAbandon,
  onComplete,
}: ReadingContentReviewPanelProps) {
  const actionsDisabled =
    reviewSessionId === null || isReviewSessionLoading || isReviewSubmitting;

  return (
    <div
      className={`pointer-events-none fixed inset-x-4 bottom-4 ${READING_REVIEW_PANEL_Z_CLASS} md:inset-x-auto md:right-6 md:top-[calc(var(--lumoralingo-titlebar-height,0px)+5rem)] md:bottom-auto md:w-[360px]`}
    >
      <section className="pointer-events-auto rounded-3xl border border-border bg-surface-card/95 p-4 shadow-2xl backdrop-blur-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-[11px] uppercase tracking-[0.28em] text-text-muted">
              Content Review
            </div>
            <div className="mt-2 text-lg font-semibold text-text-primary">
              {title}
            </div>
            <p className="mt-2 text-sm leading-6 text-text-secondary">
              Click words or collocations that still feel difficult. Each one
              counts once in this review session.
            </p>
          </div>
          <div className="rounded-2xl border border-border bg-surface-canvas/80 px-3 py-2 text-right">
            <div className="text-[11px] uppercase tracking-[0.22em] text-text-muted">
              Signals
            </div>
            <div className="mt-1 text-2xl font-semibold text-text-primary">
              {reviewSignalCount}
            </div>
          </div>
        </div>

        <div className="mt-3 rounded-2xl border border-border bg-surface-canvas/80 px-3 py-3 text-xs text-text-secondary">
          {isReviewSessionLoading ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Starting review session...
            </span>
          ) : reviewSessionId ? (
            <span>Review session #{reviewSessionId} is active.</span>
          ) : (
            <span>
              Session unavailable. Reload this review if the actions stay
              disabled.
            </span>
          )}
        </div>

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onComplete}
            disabled={actionsDisabled}
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-2xl bg-action-primary-bg px-4 py-3 text-xs font-semibold uppercase tracking-[0.18em] text-text-inverse transition-colors hover:bg-action-primary-bg/90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isReviewSubmitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <CheckCircle2 className="h-4 w-4" />
            )}
            Complete Review
          </button>
          <button
            type="button"
            onClick={onAbandon}
            disabled={actionsDisabled}
            className="inline-flex items-center justify-center gap-2 rounded-2xl border border-border bg-surface-canvas/80 px-4 py-3 text-xs font-semibold uppercase tracking-[0.18em] text-text-secondary transition-colors hover:border-status-error-fg/40 hover:text-status-error-fg disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RotateCcw className="h-4 w-4" />
            Abandon
          </button>
        </div>
      </section>
    </div>
  );
}
