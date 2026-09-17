import { useI18n } from "@lumoralingo/i18n/react";
import { CheckCircle2, ChevronDown, ChevronUp, Loader2, X } from "lucide-react";

import type { ReadingReviewAgendaItem } from "@lumoralingo/shared";
import { READING_REVIEW_SIDEBAR_Z_CLASS } from "./reviewState";

type ReadingContentReviewSidebarProps = {
  isReviewSessionLoading: boolean;
  isReviewSubmitting: boolean;
  isMobileOpen: boolean;
  reviewSessionId: number | string | null;
  savedLookupCount: number;
  title: string;
  targets: ReadingReviewAgendaItem[];
  previousTarget?: number | null;
  nextTarget?: number | null;
  onComplete: () => void;
  onJumpToSentence: (sentenceIndex: number) => void;
  onMobileOpenChange: (open: boolean) => void;
};

export function ReadingContentReviewSidebar({
  isReviewSessionLoading,
  isReviewSubmitting,
  isMobileOpen,
  reviewSessionId,
  savedLookupCount,
  title,
  targets,
  previousTarget = null,
  nextTarget = null,
  onComplete,
  onJumpToSentence,
  onMobileOpenChange,
}: ReadingContentReviewSidebarProps) {
  const { t, formatter } = useI18n();
  const actionsDisabled =
    reviewSessionId === null || isReviewSessionLoading || isReviewSubmitting;
  const previousDisabled = previousTarget === null;
  const nextDisabled = nextTarget === null;
  const revisitedTargetCount = targets.filter(
    (target) => target.wasLookedUpAgain,
  ).length;

  return (
    <>
      {!isMobileOpen ? (
        <button
          type="button"
          aria-expanded={false}
          onClick={() => onMobileOpenChange(true)}
          className={`fixed inset-x-3 bottom-[calc(var(--app-mobile-bottom-nav-height,0px)+0.75rem+env(safe-area-inset-bottom,0px))] ${READING_REVIEW_SIDEBAR_Z_CLASS} flex items-center justify-between gap-3 rounded-t-2xl border border-border border-b-0 bg-surface-card/95 px-4 py-3 text-start shadow-lg backdrop-blur-xl lg:hidden`}
        >
          <span className="min-w-0">
            <span className="block text-xs font-semibold uppercase tracking-[0.18em] text-text-muted">
              {t("reading:review.openPanel")}
            </span>
            <span className="mt-1 block truncate text-sm font-semibold text-text-primary">
              {title}
            </span>
          </span>
          <span className="shrink-0 rounded-xl border border-border bg-surface-canvas/80 px-3 py-2 text-xs font-semibold text-text-secondary">
            {t("reading:review.targetCount", {
              count: targets.length,
              formattedCount: formatter.formatNumber(targets.length),
            })}
          </span>
        </button>
      ) : null}

      <aside
        aria-label={t("reading:review.sessionA11y")}
        className={`fixed inset-x-0 bottom-[calc(var(--app-mobile-bottom-nav-height,0px)+env(safe-area-inset-bottom,0px))] ${READING_REVIEW_SIDEBAR_Z_CLASS} flex max-h-[min(78vh,42rem)] flex-col overflow-hidden rounded-t-3xl border border-x-0 border-b-0 border-border bg-surface-card/95 shadow-xl backdrop-blur-xl transition-transform duration-200 ${
          isMobileOpen
            ? "translate-y-0"
            : "pointer-events-none translate-y-[calc(100%+1rem)]"
        } lg:inset-x-auto lg:start-4 lg:end-auto lg:top-[calc(var(--lumoralingo-titlebar-height,0px)+5rem)] lg:bottom-4 lg:max-h-none lg:w-72 lg:translate-y-0 lg:rounded-2xl lg:border lg:pointer-events-auto lg:shadow-xl`}
      >
        <div className="border-b border-border p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] uppercase tracking-[0.28em] text-text-muted">
                {t("reading:articleReview")}
              </div>
              <h2 className="mt-2 truncate text-lg font-semibold text-text-primary">
                {title}
              </h2>
            </div>
            <div className="rounded-xl border border-border bg-surface-canvas/70 px-3 py-2 text-end">
              <div className="text-[10px] uppercase tracking-[0.2em] text-text-muted">
                {t("reading:review.targets")}
              </div>
              <div className="mt-1 text-2xl font-semibold text-text-primary">
                {formatter.formatNumber(targets.length)}
              </div>
            </div>
            <button
              type="button"
              aria-label={t("reading:review.closePanel")}
              onClick={() => onMobileOpenChange(false)}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-surface-canvas/80 text-text-muted transition-colors hover:text-text-primary lg:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-3 text-xs leading-5 text-text-secondary">
            {t("reading:review.helper")}
          </p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-text-primary">
              {t("reading:review.reviewTargets")}
            </h3>
            {targets.length > 0 ? (
              <span className="text-[11px] text-text-muted">
                {t("reading:review.revisitedCount", {
                  count: formatter.formatNumber(revisitedTargetCount),
                })}
              </span>
            ) : null}
          </div>

          {targets.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-surface-canvas/50 p-4 text-sm leading-6 text-text-muted">
              {t("reading:review.empty")}
            </div>
          ) : (
            <div className="space-y-2">
              {targets.map((target) => (
                <button
                  key={target.key}
                  type="button"
                  aria-label={t("reading:review.jumpToSentence", {
                    target: target.text,
                    sentence: formatter.formatNumber(target.sentenceIndex + 1),
                  })}
                  onClick={() => {
                    onJumpToSentence(target.sentenceIndex);
                    onMobileOpenChange(false);
                  }}
                  className="w-full rounded-xl border border-border bg-surface-canvas/65 p-3 text-start transition-colors hover:border-action-primary-bg/35 hover:bg-surface-raisedHover"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-text-primary">
                        {target.text}
                      </div>
                      <div className="mt-1 text-[11px] uppercase tracking-[0.16em] text-text-muted">
                        {t("reading:review.targetMeta", {
                          type: t(
                            target.queryType === "phrase"
                              ? "reading:review.queryTypes.phrase"
                              : "reading:review.queryTypes.word",
                          ),
                          sentence: formatter.formatNumber(
                            target.sentenceIndex + 1,
                          ),
                        })}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-1 text-[10px] font-semibold ${
                        target.wasLookedUpAgain
                          ? "border-action-primary-bg/30 bg-action-primary-bg/10 text-action-primary-bg"
                          : "border-border bg-surface-card text-text-muted"
                      }`}
                    >
                      {t(
                        target.wasLookedUpAgain
                          ? "reading:review.lookedUpAgain"
                          : "reading:review.toReview",
                      )}
                    </span>
                  </div>
                  <p className="mt-2 line-clamp-2 text-xs leading-5 text-text-secondary">
                    {target.sentenceText ||
                      t("reading:review.noSentenceContext")}
                  </p>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="border-t border-border bg-surface-card/95 p-4">
          <div className="mb-3 hidden grid-cols-2 gap-2 lg:grid">
            <button
              type="button"
              aria-label={t("reading:review.previousHighlight")}
              disabled={previousDisabled}
              onClick={() => {
                if (previousTarget !== null) {
                  onJumpToSentence(previousTarget);
                }
              }}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-surface-canvas/70 px-3 py-2.5 text-xs font-semibold text-text-secondary transition-colors hover:border-action-primary-bg/35 hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronUp className="h-4 w-4" />
              {t("reading:review.previous")}
            </button>
            <button
              type="button"
              aria-label={t("reading:review.nextHighlight")}
              disabled={nextDisabled}
              onClick={() => {
                if (nextTarget !== null) {
                  onJumpToSentence(nextTarget);
                }
              }}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-surface-canvas/70 px-3 py-2.5 text-xs font-semibold text-text-secondary transition-colors hover:border-action-primary-bg/35 hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t("reading:review.next")}
              <ChevronDown className="h-4 w-4" />
            </button>
          </div>

          <div className="mb-3 rounded-xl border border-border bg-surface-canvas/70 px-3 py-3 text-xs text-text-secondary">
            {isReviewSessionLoading ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t("reading:review.starting")}
              </span>
            ) : reviewSessionId ? (
              <span>
                {t("reading:review.activeSession", {
                  count: savedLookupCount,
                  sessionId: String(reviewSessionId),
                  lookupCount: formatter.formatNumber(savedLookupCount),
                })}
              </span>
            ) : (
              <span>{t("reading:review.unavailable")}</span>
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
              {t("reading:review.completeNext")}
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
