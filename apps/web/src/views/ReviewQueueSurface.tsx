import { useLayoutEffect, useMemo, useRef } from "react";
import type { MouseEvent } from "react";
import type { SentenceReviewAction } from "@noquitlingo/api";
import type { MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { normalizeStudyHighlights } from "@noquitlingo/shared";
import {
  BookOpen,
  CheckCircle,
  Loader2,
  RefreshCw,
  RotateCcw,
  Volume2,
  Zap,
} from "lucide-react";

import {
  SentenceReviewHelpActions,
  SentenceReviewHelpPanel,
} from "../components/review/SentenceReviewAssistance";
import { SentenceBlock } from "../components/content/shared";
import type { Collocation } from "../components/content/types";
import {
  BackArrowIcon,
  ForwardArrowIcon,
} from "../components/ui/DirectionalIcons";

export interface ReviewQueueItem {
  id: number;
  source_id: string;
  source_title?: string | null;
  chapter_title?: string | null;
  difficulty_type: string;
  sentence_text: string;
  highlighted_items?: string[];
  is_first_review: boolean;
}

export interface ReviewContextData {
  previous_sentence?: string | null;
  target_sentence: string;
  next_sentence?: string | null;
}

export type ReviewQueueCollocation = Collocation;

export interface ReviewQueueSurfaceProps {
  currentItem?: ReviewQueueItem;
  currentIndex: number;
  queueLength: number;
  loading?: boolean;
  queueLoadFailed?: boolean;
  hasCurrentEpisode?: boolean;
  showTopNavSlot?: boolean;
  topNavSlot?: React.ReactNode;
  collocations?: ReviewQueueCollocation[];
  contextData?: ReviewContextData | null;
  showContext?: boolean;
  loadingContext?: boolean;
  showHelpPanel?: boolean;
  helpStage?: number;
  completedHelpStage?: number;
  helpContent?: string;
  explanationDirection?: "ltr" | "rtl";
  isLoadingHelp?: boolean;
  isSubmitting?: boolean;
  selectedAction?: SentenceReviewAction | null;
  advanceError?: boolean;
  onBack: () => void;
  onPlayAudio: (text: string) => void;
  onToggleContext: () => void;
  onRefreshQueue: () => void;
  onStartRandomReview: () => void;
  onWordClick: (word: string, sentence: string) => void;
  onForgot: () => void;
  onAction: (action: "remembered" | "easy") => void;
  onNext: () => void;
  onHelpResponse: (remembered: boolean) => void;
  onRetryHelp: () => void;
  onSkipHelp: () => void;
}

const RATING_OPTIONS = [
  {
    action: "forgot",
    labelKey: "learning:sentenceReview.forgot" satisfies MessageKey,
    icon: RotateCcw,
  },
  {
    action: "remembered",
    labelKey: "learning:sentenceReview.remembered" satisfies MessageKey,
    icon: CheckCircle,
  },
  {
    action: "easy",
    labelKey: "learning:sentenceReview.easy" satisfies MessageKey,
    icon: Zap,
  },
] as const;

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus";
const toolClass = `inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border-0 bg-transparent text-text-secondary transition-colors hover:text-text-primary aria-pressed:text-action-primary-bg ${focusClass} disabled:opacity-50`;

export function ReviewQueueSurface({
  currentItem,
  currentIndex,
  queueLength,
  loading = false,
  queueLoadFailed = false,
  hasCurrentEpisode = false,
  showTopNavSlot = true,
  topNavSlot,
  collocations = [],
  contextData = null,
  showContext = false,
  loadingContext = false,
  showHelpPanel = false,
  helpStage = 1,
  completedHelpStage = helpStage,
  helpContent = "",
  explanationDirection = "ltr",
  isLoadingHelp = false,
  isSubmitting = false,
  selectedAction = null,
  advanceError = false,
  onBack,
  onPlayAudio,
  onToggleContext,
  onRefreshQueue,
  onStartRandomReview,
  onWordClick,
  onForgot,
  onAction,
  onNext,
  onHelpResponse,
  onRetryHelp,
  onSkipHelp,
}: ReviewQueueSurfaceProps) {
  const { formatter, t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const reviewTargetSets = useMemo(
    () => normalizeStudyHighlights(currentItem?.highlighted_items || []),
    [currentItem?.highlighted_items],
  );
  const sourceLabel = [currentItem?.source_title, currentItem?.chapter_title]
    .map((title) => title?.trim())
    .filter(Boolean)
    .join(" · ");
  const hasHighlights =
    Boolean(currentItem?.highlighted_items?.length) || collocations.length > 0;
  const context = showContext ? contextData : null;

  // CSS auto margins center short content without clipping long content. Only
  // navigation resets the scroll position; streamed help must not pull it away.
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [currentItem?.id, showContext, showHelpPanel, helpStage]);

  const handleSentenceClick = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    const word = target.dataset?.word;
    if (word && currentItem) {
      onWordClick(
        word.toLowerCase(),
        target.dataset?.sentence || currentItem.sentence_text,
      );
    }
  };

  return (
    <div className="flex h-safe-viewport-titlebar flex-col overflow-hidden bg-surface-canvas font-sans text-text-primary">
      {showTopNavSlot && <div className="hidden md:block">{topNavSlot}</div>}
      <header
        className="shrink-0 border-b border-border-subtle px-4 pb-2"
        style={{ paddingTop: "calc(env(safe-area-inset-top) + 0.5rem)" }}
      >
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={onBack}
              className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-2 text-sm text-text-secondary transition-colors hover:bg-surface-cardHover hover:text-text-primary ${focusClass}`}
            >
              <BackArrowIcon aria-hidden="true" className="h-4 w-4" />
              <span>{t("learning:sentenceReview.back")}</span>
            </button>
            <span aria-hidden="true" className="h-5 w-px bg-border-subtle" />
            <h1 className="font-sans text-sm font-semibold tracking-tight sm:text-base">
              {t("learning:sentenceReview.title")}
            </h1>
          </div>
          {!loading && currentItem && queueLength > 0 ? (
            <div
              data-testid="sentence-review-progress"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5 tabular-nums"
            >
              <span className="font-medium text-text-primary">
                {t("learning:sentenceReview.cardPosition", {
                  current: formatter.formatNumber(currentIndex + 1),
                  total: formatter.formatNumber(queueLength),
                })}
              </span>
              <span className="text-text-muted">
                {t("learning:sentenceReview.pendingCount", {
                  count: formatter.formatNumber(
                    Math.max(0, queueLength - currentIndex),
                  ),
                })}
              </span>
            </div>
          ) : null}
        </div>
      </header>
      <main
        className={`mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-4 pt-1 ${
          hasCurrentEpisode
            ? "pb-[calc(2.8rem+env(safe-area-inset-bottom,0px))] md:pb-4"
            : "pb-[calc(1rem+env(safe-area-inset-bottom,0px))]"
        }`}
      >
        {loading ? (
          <div
            role="status"
            className="flex flex-1 flex-col items-center justify-center gap-4 text-sm text-text-secondary"
          >
            <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin" />
            {t("learning:sentenceReview.loadingQueue")}
          </div>
        ) : queueLength === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain py-6">
            <section
              role={queueLoadFailed ? "alert" : undefined}
              className="my-auto flex shrink-0 flex-col items-center text-center"
            >
              <div className="mb-6 flex h-16 w-16 items-center justify-center rounded-2xl border border-border-subtle bg-surface-card">
                {queueLoadFailed ? (
                  <RefreshCw
                    aria-hidden="true"
                    className="h-7 w-7 text-text-secondary"
                  />
                ) : (
                  <CheckCircle
                    aria-hidden="true"
                    className="h-7 w-7 text-text-secondary"
                  />
                )}
              </div>
              <h2 className="font-sans text-2xl font-semibold tracking-tight sm:text-3xl">
                {t(
                  queueLoadFailed
                    ? "learning:reviewHub.unavailableTitle"
                    : "learning:sentenceReview.emptyTitle",
                )}
              </h2>
              <p className="mt-3 max-w-sm text-sm leading-6 text-text-secondary">
                {t(
                  queueLoadFailed
                    ? "learning:reviewHub.unavailableMessage"
                    : "learning:sentenceReview.emptyMessage",
                )}
              </p>
              <div className="mt-8 flex w-full max-w-sm flex-col gap-3">
                {!queueLoadFailed ? (
                  <button
                    type="button"
                    onClick={onStartRandomReview}
                    className={`inline-flex min-h-[52px] items-center justify-center gap-2 rounded-xl bg-action-primary-bg px-5 py-3 text-sm font-semibold text-action-primary-fg transition-colors hover:bg-action-primary-bg/90 ${focusClass}`}
                  >
                    <Zap aria-hidden="true" className="h-4 w-4" />
                    {t("learning:sentenceReview.randomReview")}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={onRefreshQueue}
                  className={`inline-flex min-h-[52px] items-center justify-center gap-2 rounded-xl border border-border-default bg-surface-card px-5 py-3 text-sm font-medium transition-colors hover:bg-surface-raisedHover ${focusClass}`}
                >
                  <RefreshCw
                    aria-hidden="true"
                    className="h-4 w-4 text-text-secondary"
                  />
                  {t("learning:sentenceReview.refreshQueue")}
                </button>
              </div>
            </section>
          </div>
        ) : currentItem ? (
          <>
            <div
              ref={scrollRef}
              data-testid={
                showHelpPanel
                  ? "sentence-review-help-scroll"
                  : "sentence-review-scroll"
              }
              className="custom-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain pb-4"
            >
              <div className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-3 px-1">
                <div className="min-w-0 flex-1">
                  {sourceLabel ? (
                    <p
                      dir="auto"
                      className="truncate text-xs leading-5 text-text-muted"
                      title={sourceLabel}
                    >
                      {sourceLabel}
                    </p>
                  ) : null}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => onPlayAudio(currentItem.sentence_text)}
                    title={t("learning:sentenceReview.playSentence")}
                    className={toolClass}
                  >
                    <Volume2 aria-hidden="true" className="h-[18px] w-[18px]" />
                  </button>
                  <button
                    type="button"
                    onClick={onToggleContext}
                    disabled={loadingContext}
                    aria-pressed={showContext}
                    title={t("learning:sentenceReview.toggleContext")}
                    className={toolClass}
                  >
                    {loadingContext ? (
                      <Loader2
                        aria-hidden="true"
                        className="h-[18px] w-[18px] animate-spin"
                      />
                    ) : (
                      <BookOpen
                        aria-hidden="true"
                        className="h-[18px] w-[18px]"
                      />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={onRefreshQueue}
                    title={t("learning:sentenceReview.refreshQueue")}
                    className={toolClass}
                  >
                    <RefreshCw
                      aria-hidden="true"
                      className="h-[18px] w-[18px]"
                    />
                  </button>
                </div>
              </div>
              <div
                className="my-auto shrink-0"
                data-testid={
                  showHelpPanel
                    ? "sentence-review-help-content"
                    : "sentence-review-content"
                }
              >
                <div
                  className={
                    showHelpPanel
                      ? "px-1 pb-2"
                      : "rounded-3xl border border-border-subtle bg-surface-card p-6 sm:p-8"
                  }
                >
                  {!showHelpPanel ? (
                    <p className="mb-6 text-xs font-medium text-text-muted">
                      {t(
                        currentItem.is_first_review
                          ? "learning:sentenceReview.firstReview"
                          : "learning:sentenceReview.scheduledReview",
                      )}
                    </p>
                  ) : null}
                  {context?.previous_sentence ? (
                    <p
                      dir="ltr"
                      className="mb-5 text-start text-sm leading-relaxed text-text-secondary"
                    >
                      {context.previous_sentence}
                    </p>
                  ) : null}
                  <div
                    dir="ltr"
                    onClick={handleSentenceClick}
                    className={`break-words text-start font-serif leading-relaxed text-text-primary [overflow-wrap:anywhere] ${showHelpPanel ? "text-xl md:text-3xl md:leading-relaxed" : "text-[22px] sm:text-3xl sm:leading-relaxed"}`}
                  >
                    <SentenceBlock
                      text={currentItem.sentence_text}
                      compactSpacing
                      showHighlights
                      studyWordSet={reviewTargetSets.studyWordSet}
                      studyPhraseSet={reviewTargetSets.studyPhraseSet}
                      collocations={collocations}
                      interactiveLookupScope="highlighted"
                    />
                  </div>
                  {context?.next_sentence ? (
                    <p
                      dir="ltr"
                      className="mt-5 text-start text-sm leading-relaxed text-text-secondary"
                    >
                      {context.next_sentence}
                    </p>
                  ) : null}
                  {!showHelpPanel && hasHighlights ? (
                    <p className="mt-6 text-xs leading-5 text-text-muted">
                      {t("learning:sentenceReview.tapHighlights")}
                    </p>
                  ) : null}
                </div>
                {showHelpPanel ? (
                  <SentenceReviewHelpPanel
                    helpContent={helpContent}
                    helpStage={helpStage}
                    isLoadingHelp={isLoadingHelp}
                    isSubmitting={isSubmitting}
                    explanationDirection={explanationDirection}
                    onRetryHelp={onRetryHelp}
                  />
                ) : null}
              </div>
            </div>
            {showHelpPanel ? (
              <SentenceReviewHelpActions
                helpStage={completedHelpStage}
                isSubmitting={isSubmitting}
                onHelpResponse={onHelpResponse}
                onSkipHelp={onSkipHelp}
              />
            ) : (
              <div
                className="shrink-0 space-y-3 border-t border-border-subtle pt-3"
                data-testid="sentence-review-actions"
              >
                <div
                  role="group"
                  aria-label={t("learning:sentenceReview.title")}
                  aria-busy={isSubmitting}
                  className="grid grid-cols-3 gap-2.5"
                >
                  {RATING_OPTIONS.map(({ action, icon: Icon, labelKey }) => (
                    <button
                      type="button"
                      key={action}
                      onClick={
                        action === "forgot" ? onForgot : () => onAction(action)
                      }
                      disabled={
                        isSubmitting ||
                        advanceError ||
                        (selectedAction === "forgot" && action !== "forgot")
                      }
                      aria-pressed={selectedAction === action}
                      className={`flex min-h-[64px] min-w-0 flex-col items-center justify-center gap-1.5 rounded-xl border px-2 py-3 text-center text-[13px] font-semibold leading-5 transition-colors sm:min-h-[56px] sm:flex-row sm:gap-2 ${focusClass} disabled:cursor-not-allowed disabled:opacity-50 ${selectedAction === action ? "border-action-primary-bg bg-action-primary-bg text-action-primary-fg" : "border-border-default bg-surface-card text-text-primary hover:bg-surface-raisedHover"}`}
                    >
                      <Icon
                        aria-hidden="true"
                        className="h-[18px] w-[18px] shrink-0"
                      />
                      <span className="break-words">{t(labelKey)}</span>
                    </button>
                  ))}
                </div>
                {advanceError ? (
                  <p role="alert" className="text-sm text-status-error-fg">
                    {t("learning:sentenceReview.errors.action")}
                  </p>
                ) : null}
                {selectedAction === "forgot" || advanceError ? (
                  <button
                    type="button"
                    onClick={() => onNext()}
                    disabled={isSubmitting}
                    className={`flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-action-primary-bg px-5 py-3 text-sm font-semibold text-action-primary-fg transition-colors hover:bg-action-primary-bg/90 ${focusClass} disabled:opacity-50`}
                  >
                    <span>
                      {t(
                        advanceError
                          ? "common:actions.retry"
                          : "learning:sentenceReview.next",
                      )}
                    </span>
                    {isSubmitting ? (
                      <Loader2
                        aria-hidden="true"
                        className="h-4 w-4 animate-spin"
                      />
                    ) : (
                      <ForwardArrowIcon
                        aria-hidden="true"
                        className="h-4 w-4"
                      />
                    )}
                  </button>
                ) : null}
              </div>
            )}
          </>
        ) : null}
      </main>
    </div>
  );
}
