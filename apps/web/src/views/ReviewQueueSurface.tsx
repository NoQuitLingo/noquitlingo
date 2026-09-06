import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties, MouseEvent } from "react";
import type { SentenceReviewAction } from "@lumoralingo/api";
import type { MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { normalizeStudyHighlights } from "@lumoralingo/shared";
import {
  BookOpen,
  Brain,
  CheckCircle,
  Loader2,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Volume2,
  Zap,
} from "lucide-react";

import {
  SentenceReviewHelpActions,
  SentenceReviewHelpPanel,
} from "../components/review/SentenceReviewAssistance";
import { SentenceBlock } from "../components/content/shared";
import type { Collocation } from "../components/content/types";
import { BackArrowIcon } from "../components/ui/DirectionalIcons";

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
  hasCurrentEpisode?: boolean;
  showTopNavSlot?: boolean;
  topNavSlot?: React.ReactNode;
  collocations?: ReviewQueueCollocation[];
  contextData?: ReviewContextData | null;
  showContext?: boolean;
  loadingContext?: boolean;
  showHelpPanel?: boolean;
  helpStage?: number;
  helpContent?: string;
  explanationDirection?: "ltr" | "rtl";
  isLoadingHelp?: boolean;
  isSubmitting?: boolean;
  selectedAction?: SentenceReviewAction | null;
  onBack: () => void;
  onPlayAudio: (text: string) => void;
  onToggleContext: () => void;
  onRefreshQueue: () => void;
  onStartRandomReview: () => void;
  onWordClick: (word: string, sentence: string) => void;
  onForgot: () => void;
  onAction: (action: SentenceReviewAction) => void;
  onNext: () => void;
  onHelpResponse: (remembered: boolean) => void;
  onRetryHelp: () => void;
  onSkipHelp: () => void;
}

interface HighlightedSentenceProps {
  text: string;
  highlights?: string[];
  clickable?: boolean;
  onWordClick?: (word: string, sentence: string) => void;
  sentence?: string;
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

const HighlightedSentence = ({
  text,
  highlights = [],
  clickable = false,
  onWordClick,
  sentence,
}: HighlightedSentenceProps) => {
  if (!highlights || highlights.length === 0) {
    return <span>{text}</span>;
  }

  const pattern = highlights
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const regex = new RegExp(`(${pattern})`, "gi");
  const parts = text.split(regex);

  return (
    <>
      {parts.map((part, i) => {
        const isHighlight = highlights.some(
          (h) => h.toLowerCase() === part.toLowerCase(),
        );
        return isHighlight ? (
          <mark
            key={i}
            className={`bg-action-primary-bg/20 text-action-primary-bg px-1 rounded ${
              clickable
                ? "cursor-pointer hover:bg-action-primary-bg/40 transition-colors animate-[pulse-highlight_1.5s_ease-in-out_2]"
                : ""
            }`}
            style={
              clickable
                ? ({
                    animation: "pulse-highlight 0.6s ease-in-out 3",
                  } as CSSProperties)
                : undefined
            }
            onClick={
              clickable && onWordClick
                ? (e: MouseEvent<HTMLElement>) => {
                    e.stopPropagation();
                    onWordClick(part, sentence || text);
                  }
                : undefined
            }
          >
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        );
      })}
      {clickable && (
        <style>{`
          @keyframes pulse-highlight {
            0%, 100% { background-color: rgb(var(--color-action-primary-bg-rgb) / 0.2); }
            50% { background-color: rgb(var(--color-action-primary-bg-rgb) / 0.4); box-shadow: 0 0 8px rgb(var(--color-action-primary-bg-rgb) / 0.3); }
          }
        `}</style>
      )}
    </>
  );
};

export function ReviewQueueSurface({
  currentItem,
  currentIndex,
  queueLength,
  loading = false,
  hasCurrentEpisode = false,
  showTopNavSlot = true,
  topNavSlot,
  collocations = [],
  contextData = null,
  showContext = false,
  loadingContext = false,
  showHelpPanel = false,
  helpStage = 1,
  helpContent = "",
  explanationDirection = "ltr",
  isLoadingHelp = false,
  isSubmitting = false,
  selectedAction = null,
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
  const [isSentenceOverflowing, setIsSentenceOverflowing] = useState(false);
  const sentenceViewportRef = useRef<HTMLDivElement | null>(null);
  const sentenceContentRef = useRef<HTMLDivElement | null>(null);
  const reviewTargetSets = useMemo(
    () => normalizeStudyHighlights(currentItem?.highlighted_items || []),
    [currentItem?.highlighted_items],
  );

  const resetSentenceViewportScroll = useCallback(() => {
    const viewport = sentenceViewportRef.current;
    if (!viewport) return;
    viewport.scrollTop = 0;
  }, []);

  const measureSentenceOverflow = useCallback(() => {
    const viewport = sentenceViewportRef.current;
    const content = sentenceContentRef.current;
    if (!viewport || !content) {
      setIsSentenceOverflowing(false);
      return;
    }

    const isOverflowing = viewport.scrollHeight > viewport.clientHeight + 2;
    setIsSentenceOverflowing(isOverflowing);

    if (isOverflowing && viewport.scrollTop !== 0) {
      viewport.scrollTop = 0;
    }
  }, []);

  useLayoutEffect(() => {
    resetSentenceViewportScroll();
    measureSentenceOverflow();

    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      measureSentenceOverflow();
      raf2 = window.requestAnimationFrame(() => {
        measureSentenceOverflow();
      });
    });

    const observer = new ResizeObserver(() => {
      measureSentenceOverflow();
    });

    const viewport = sentenceViewportRef.current;
    const content = sentenceContentRef.current;
    if (viewport) observer.observe(viewport);
    if (content) observer.observe(content);

    window.addEventListener("resize", measureSentenceOverflow);

    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      observer.disconnect();
      window.removeEventListener("resize", measureSentenceOverflow);
    };
  }, [
    currentItem?.id,
    currentItem?.sentence_text,
    currentItem?.highlighted_items?.length,
    collocations.length,
    showContext,
    showHelpPanel,
    measureSentenceOverflow,
    resetSentenceViewportScroll,
  ]);

  useEffect(() => {
    if (!currentItem?.id) return;

    let cancelled = false;
    const remeasure = () => {
      if (cancelled) return;
      measureSentenceOverflow();
    };

    const rafId = window.requestAnimationFrame(remeasure);
    const t1 = window.setTimeout(remeasure, 120);
    const t2 = window.setTimeout(remeasure, 360);
    const t3 = window.setTimeout(remeasure, 900);

    const fontSet = document.fonts;
    const onFontsLoaded = () => {
      remeasure();
    };

    if (fontSet) {
      fontSet.addEventListener("loadingdone", onFontsLoaded);
      void fontSet.ready.then(onFontsLoaded).catch(() => {
        // no-op
      });
    }

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      if (fontSet) {
        fontSet.removeEventListener("loadingdone", onFontsLoaded);
      }
    };
  }, [currentItem?.id, measureSentenceOverflow]);

  const renderEmptyState = () => (
    <div className="flex flex-col items-center justify-center flex-1 px-4 relative z-10">
      <div className="w-24 h-24 rounded-full bg-action-primary-bg/5 flex items-center justify-center mb-8 border border-action-primary-bg/20 shadow-[0_0_30px_rgba(var(--color-action-primary-bg-rgb),0.1)] animate-pulse-slow">
        <CheckCircle className="w-12 h-12 text-action-primary-bg" />
      </div>
      <h2 className="text-3xl font-serif text-text-primary font-bold mb-3 tracking-tight">
        {t("learning:sentenceReview.emptyTitle")}
      </h2>
      <p className="text-text-secondary text-base text-center max-w-sm mb-10 leading-relaxed">
        {t("learning:sentenceReview.emptyMessage")}
      </p>

      <div className="flex flex-col sm:flex-row gap-4">
        <button
          onClick={onStartRandomReview}
          className="group relative flex items-center gap-3 px-8 py-4 bg-action-primary-bg text-text-inverse rounded-xl font-bold uppercase tracking-wider text-sm hover:bg-action-primary-bg/90 transition-all duration-300 shadow-lg shadow-action-primary-bg/20 overflow-hidden"
        >
          <div className="absolute inset-0 bg-surface-card/30 translate-y-full group-hover:translate-y-0 transition-transform duration-300" />
          <Zap className="w-4 h-4 relative z-10" />
          <span className="relative z-10">
            {t("learning:sentenceReview.randomReview")}
          </span>
        </button>

        <button
          onClick={onRefreshQueue}
          className="flex items-center gap-2 px-8 py-4 bg-surface-card text-text-primary rounded-xl border border-border font-bold uppercase tracking-wider text-sm hover:bg-surface-raised hover:border-border-hover transition-all duration-300"
        >
          <RefreshCw className="w-4 h-4 text-text-secondary" />
          <span>{t("learning:sentenceReview.refreshQueue")}</span>
        </button>
      </div>
    </div>
  );

  const renderStats = () => (
    <div
      data-testid="sentence-review-progress"
      className="inline-flex max-w-full items-center gap-2"
    >
      <span className="text-[9px] font-mono text-text-secondary tracking-wider whitespace-nowrap">
        <span className="text-text-muted me-1">
          {t("learning:sentenceReview.cardLabel")}
        </span>
        <strong className="text-text-primary">
          {formatter.formatNumber(currentIndex + 1)}
        </strong>
        <span className="text-text-muted mx-1">/</span>
        <span className="text-text-muted">
          {formatter.formatNumber(queueLength)}
        </span>
      </span>
      <span className="w-px h-3 bg-border" />
      <span className="text-[9px] font-mono text-text-secondary tracking-wider whitespace-nowrap">
        <span className="text-text-muted me-1">
          {t("learning:sentenceReview.pendingLabel")}
        </span>
        <strong className="text-text-primary">
          {formatter.formatNumber(queueLength)}
        </strong>
      </span>
    </div>
  );

  const renderSentence = () =>
    currentItem && (
      <SentenceBlock
        text={currentItem.sentence_text}
        compactSpacing={showHelpPanel}
        showHighlights={true}
        studyWordSet={reviewTargetSets.studyWordSet}
        studyPhraseSet={reviewTargetSets.studyPhraseSet}
        collocations={collocations}
        interactiveLookupScope="highlighted"
      />
    );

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

  const toolClass =
    "inline-flex h-11 w-11 shrink-0 items-center justify-center border-0 bg-transparent text-text-secondary transition-colors hover:text-text-primary aria-pressed:text-action-primary-bg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action-primary-bg disabled:opacity-50";

  const renderHelpReview = () => {
    if (!currentItem) return null;
    const sourceLabel = [currentItem.source_title, currentItem.chapter_title]
      .filter(Boolean)
      .join(" · ");
    return (
      <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-4">
        <div
          data-testid="sentence-review-help-scroll"
          className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain custom-scrollbar pb-4"
        >
          <div className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-3 px-1">
            <div className="min-w-0 flex-1">
              {sourceLabel && (
                <p
                  className="truncate text-xs text-text-muted"
                  title={sourceLabel}
                >
                  {sourceLabel}
                </p>
              )}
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
                  <BookOpen aria-hidden="true" className="h-[18px] w-[18px]" />
                )}
              </button>
              <button
                type="button"
                onClick={onRefreshQueue}
                title={t("learning:sentenceReview.refreshQueue")}
                className={toolClass}
              >
                <RefreshCw aria-hidden="true" className="h-[18px] w-[18px]" />
              </button>
            </div>
          </div>
          <div
            className="my-auto shrink-0"
            data-testid="sentence-review-help-content"
          >
            <div className="px-1 pb-2">
              {showContext && contextData && (
                <div
                  dir="ltr"
                  className="mb-5 space-y-3 border-s-2 border-border ps-4 text-start text-sm leading-relaxed text-text-secondary"
                >
                  {contextData.previous_sentence && (
                    <p>{contextData.previous_sentence}</p>
                  )}
                  <p className="text-text-primary">
                    <HighlightedSentence
                      text={contextData.target_sentence}
                      highlights={currentItem.highlighted_items}
                    />
                  </p>
                  {contextData.next_sentence && (
                    <p>{contextData.next_sentence}</p>
                  )}
                </div>
              )}
              <div
                dir="ltr"
                onClick={handleSentenceClick}
                className="break-words text-start font-serif text-xl leading-relaxed text-text-primary md:text-3xl md:leading-relaxed"
              >
                {renderSentence()}
              </div>
            </div>
            <div className="shrink-0">
              <SentenceReviewHelpPanel
                helpContent={helpContent}
                helpStage={helpStage}
                isLoadingHelp={isLoadingHelp}
                isSubmitting={isSubmitting}
                explanationDirection={explanationDirection}
                onRetryHelp={onRetryHelp}
              />
            </div>
          </div>
        </div>
        <SentenceReviewHelpActions
          helpStage={helpStage}
          isSubmitting={isSubmitting}
          onHelpResponse={onHelpResponse}
          onSkipHelp={onSkipHelp}
        />
      </div>
    );
  };

  const renderReviewCard = () => {
    if (!currentItem) return null;

    return (
      <div className="flex-1 min-h-0 flex flex-col w-full max-w-4xl mx-auto px-4 relative z-10 pb-1 md:pb-3">
        <div className="relative bg-surface-card/95 backdrop-blur-2xl border border-border rounded-2xl md:rounded-3xl overflow-hidden shadow-2xl flex flex-col min-h-[42vh] md:min-h-[360px] flex-1">
          <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-action-primary-bg/0 via-action-primary-bg/50 to-action-primary-bg/0 opacity-30" />

          <div className="flex items-center justify-end px-4 py-3 md:px-6 md:py-4 border-b border-border/60 bg-surface-card/90 gap-2">
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => onPlayAudio(currentItem.sentence_text)}
                className={toolClass}
                title={t("learning:sentenceReview.playSentence")}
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
                  <BookOpen aria-hidden="true" className="h-[18px] w-[18px]" />
                )}
              </button>
              <button
                type="button"
                onClick={onRefreshQueue}
                className={toolClass}
                title={t("learning:sentenceReview.refreshQueue")}
              >
                <RefreshCw aria-hidden="true" className="h-[18px] w-[18px]" />
              </button>
            </div>
          </div>

          <div
            className={`overflow-y-auto custom-scrollbar transition-all duration-500 ease-in-out ${showContext ? "max-h-[50vh] border-b border-border/60" : "max-h-0"}`}
          >
            {contextData && (
              <div className="bg-surface-canvas p-6 text-sm font-serif leading-relaxed text-text-secondary md:text-base">
                {contextData.previous_sentence && (
                  <p className="mb-4 opacity-50 ps-4 border-s-2 border-transparent">
                    {contextData.previous_sentence}
                  </p>
                )}
                <div className="ps-4 border-s-2 border-status-info-fg text-text-primary my-4 py-1 relative">
                  <div className="absolute inset-0 bg-status-info-fg/5 -z-10 blur-sm rounded-e-lg" />
                  <HighlightedSentence
                    text={contextData.target_sentence}
                    highlights={currentItem.highlighted_items || []}
                  />
                </div>
                {contextData.next_sentence && (
                  <p className="mt-4 opacity-50 ps-4 border-s-2 border-transparent">
                    {contextData.next_sentence}
                  </p>
                )}
              </div>
            )}
          </div>

          <div
            ref={sentenceViewportRef}
            className={`flex-1 min-h-0 overflow-y-auto custom-scrollbar flex flex-col items-center relative group min-h-[25vh] md:min-h-[400px] ${
              isSentenceOverflowing
                ? "justify-start px-4 md:px-12 py-2 md:py-4"
                : "justify-center p-4 md:p-12"
            }`}
          >
            <div className="absolute inset-0 bg-gradient-radial from-surface-raised/70 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-1000" />

            <div
              ref={sentenceContentRef}
              className="w-full max-w-3xl relative z-10"
            >
              <div
                className={`font-serif text-xl sm:text-2xl md:text-4xl text-text-primary leading-relaxed md:leading-tight text-start transition-opacity duration-300 ${showContext ? "opacity-70" : "opacity-100"}`}
                style={{ hyphens: "auto", overflowWrap: "break-word" }}
                dir="ltr"
                onClick={handleSentenceClick}
              >
                {renderSentence()}
              </div>
            </div>
          </div>

          <div className="px-6 py-3 border-t border-border/60 bg-surface-card/90 flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
            <div className="flex flex-wrap items-center justify-center gap-2 text-[10px] font-mono uppercase tracking-widest text-text-muted">
              <span>
                {currentItem.is_first_review
                  ? t("learning:sentenceReview.firstReview")
                  : t("learning:sentenceReview.scheduledReview")}
              </span>
            </div>
          </div>
        </div>

        <div className="mt-2 md:mt-6 pb-1 md:pb-6 shrink-0">
          <div className="grid grid-cols-3 gap-2 md:gap-3 rounded-xl md:rounded-2xl border border-border/60 bg-surface-card/80 p-2 md:p-3 backdrop-blur-xl">
            {RATING_OPTIONS.map((option) => {
              const Icon = option.icon;
              const handleClick =
                option.action === "forgot"
                  ? onForgot
                  : () => onAction(option.action);

              let toneStyles = "";

              if (option.action === "forgot") {
                toneStyles =
                  "border-status-error-fg/35 text-status-error-fg bg-status-error-fg/5 hover:bg-status-error-fg/12";
              } else if (option.action === "remembered") {
                toneStyles =
                  "border-action-primary-bg/35 text-action-primary-bg bg-action-primary-bg/5 hover:bg-action-primary-bg/12";
              } else {
                toneStyles =
                  "border-status-warning-fg/35 text-status-warning-fg bg-status-warning-fg/5 hover:bg-status-warning-fg/12";
              }

              return (
                <button
                  key={option.action}
                  onClick={handleClick}
                  disabled={
                    isSubmitting ||
                    (selectedAction === "forgot" && option.action !== "forgot")
                  }
                  className={`
                      group inline-flex min-h-[48px] md:min-h-[60px] items-center justify-center gap-1.5 md:gap-2 rounded-lg md:rounded-xl
                      border px-2 py-2 text-[10px] md:text-sm font-bold uppercase tracking-wide transition-all duration-200
                      active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed ${toneStyles}
                      ${selectedAction === option.action ? "ring-2 ring-offset-2 ring-offset-surface-card ring-current" : ""}
                    `}
                >
                  {isSubmitting ? (
                    <Loader2 className="h-4 w-4 animate-spin opacity-60" />
                  ) : (
                    <>
                      <Icon className="h-3.5 w-3.5 md:h-4 md:w-4" />
                      <span className="truncate">{t(option.labelKey)}</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
          {selectedAction ? (
            <button
              type="button"
              onClick={() => onNext()}
              disabled={isSubmitting}
              className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-action-primary-bg px-5 py-3 text-sm font-bold uppercase tracking-wide text-text-inverse transition hover:bg-action-primary-bg/90 disabled:opacity-50"
            >
              <span>{t("learning:sentenceReview.next")}</span>
              <SkipForward className="h-4 w-4 rtl:-scale-x-100" />
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div className="relative h-safe-viewport-titlebar overflow-hidden bg-surface-canvas text-text-primary font-sans flex flex-col">
      {showTopNavSlot && <div className="hidden md:block">{topNavSlot}</div>}

      <div className="relative flex flex-1 min-h-0 w-full flex-col overflow-hidden">
        {!showHelpPanel && (
          <>
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
            <div className="absolute inset-0 opacity-30 pointer-events-none">
              <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
              <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
            </div>
            <div
              className="absolute inset-0 opacity-[0.02] pointer-events-none"
              style={{
                backgroundImage: `linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)`,
                backgroundSize: "80px 80px",
              }}
            />
          </>
        )}
        <header
          className="relative z-20 shrink-0 border-b border-border-default bg-surface-canvas/90 px-4 pb-3 backdrop-blur-md"
          style={{
            paddingTop: "calc(env(safe-area-inset-top) + 0.75rem)",
            minHeight: "calc(3.5rem + env(safe-area-inset-top))",
          }}
        >
          <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-card/95 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-text-secondary transition hover:bg-surface-raised hover:text-text-primary"
              >
                <BackArrowIcon className="h-3.5 w-3.5" />
                <span>{t("learning:sentenceReview.back")}</span>
              </button>
              <div className="hidden sm:flex flex-col">
                <h1 className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-text-primary">
                  <Brain className="w-3 h-3 text-action-primary-bg" />
                  {t("learning:sentenceReview.queueTitle")}
                </h1>
              </div>
            </div>
            {!loading && currentItem && queueLength > 0 ? renderStats() : null}
          </div>
        </header>

        <main
          className={`flex-1 min-h-0 flex flex-col relative z-10 ${showHelpPanel ? "overflow-hidden pt-1" : "overflow-y-auto overscroll-y-contain pt-2 md:pt-4"} ${
            hasCurrentEpisode
              ? "pb-[calc(2.8rem+env(safe-area-inset-bottom,0px))] md:pb-4"
              : "pb-[calc(1rem+env(safe-area-inset-bottom,0px))] md:pb-4"
          }`}
          style={{
            WebkitOverflowScrolling: "touch",
          }}
        >
          <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col">
            {loading ? (
              <div className="flex-1 flex flex-col items-center justify-center">
                <div className="relative">
                  <div className="absolute inset-0 bg-action-primary-bg/20 blur-xl rounded-full animate-pulse" />
                  <Loader2 className="w-10 h-10 animate-spin text-action-primary-bg relative z-10" />
                </div>
                <span className="mt-4 text-xs font-mono uppercase tracking-widest text-text-muted">
                  {t("learning:sentenceReview.loadingQueue")}
                </span>
              </div>
            ) : queueLength === 0 ? (
              renderEmptyState()
            ) : showHelpPanel ? (
              renderHelpReview()
            ) : (
              renderReviewCard()
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
