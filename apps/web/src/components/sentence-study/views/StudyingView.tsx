/**
 * StudyingView - Main sentence-by-sentence study interface
 * Shows current sentence with Clear/Unclear buttons and simplification flow
 */
import { useI18n } from "@lumoralingo/i18n/react";
import { BackChevronIcon } from "../../ui/DirectionalIcons";
import { useMemo } from "react";
import type { RefObject } from "react";
import { CheckCircle, HelpCircle, RotateCcw, BookOpen } from "lucide-react";
import MemoizedSentence from "../../reading/MemoizedSentence";
import ExplanationCard from "./ExplanationCard";
import { usePodcast } from "../../../context/PodcastContext";
import { useGlobalState } from "../../../context/GlobalContext";
import { filterCollocationsByLevel } from "../../content/shared/collocationDifficulty";
import type { Collocation } from "../../content/types";
import { trackEvent } from "../../../utils/analyticsTracker";
import { buildSentenceStudyAnalyticsContext } from "../../../utils/sentenceStudyAnalytics";

interface SentenceItem {
  text: string;
}

interface StudyingViewProps {
  currentSentence: SentenceItem | null;
  prevSentence: SentenceItem | null;
  currentIndex: number;
  totalSentences: number;
  analyticsSourceId?: string;
  highlightSet?: Set<string>;
  globalDifficultWords?: Set<string>;
  globalDifficultPhrases?: Set<string>;
  wordbookPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  collocations?: Collocation[];
  wordClicks?: string[];
  simplifiedText?: string;
  simplificationError?: string;
  simplifyStage?: number;
  isSimplifying?: boolean;
  sentenceContainerRef?: RefObject<HTMLDivElement | null>;
  onBack: () => void;
  onWordClick: (word: string, sentence: string, keyWord?: string) => void;
  onClear: () => void;
  onUnclear: () => void;
  onRetryExplanation?: () => void;
  onSimplifiedResponse: (isUnderstood: boolean) => void;
  onUndo: () => void;
  contextVisible?: boolean;
  onContextVisibilityChanged?: (visible: boolean) => void;
}

const StudyingView = ({
  // Data
  currentSentence,
  prevSentence,
  currentIndex,
  totalSentences,
  analyticsSourceId,
  highlightSet,
  globalDifficultWords = new Set(),
  globalDifficultPhrases = new Set(),
  wordbookPhraseSet = new Set(),
  knownWords = new Set(),
  collocations = [],
  wordClicks = [],
  // State
  simplifiedText = "",
  simplificationError,
  simplifyStage = 1,
  isSimplifying = false,
  // Refs
  sentenceContainerRef,
  // Handlers
  onBack,
  onWordClick,
  onClear,
  onUnclear,
  onRetryExplanation,
  onSimplifiedResponse,
  onUndo,
  contextVisible = false,
  onContextVisibilityChanged,
}: StudyingViewProps) => {
  const { currentEpisode } = usePodcast();
  const { t, formatter } = useI18n();
  const {
    state: { settings },
  } = useGlobalState();
  const showContext = contextVisible;

  const visibleCollocations = useMemo(
    () =>
      filterCollocationsByLevel(
        collocations,
        settings.collocationDisplayLevel || "core",
      ),
    [collocations, settings.collocationDisplayLevel],
  );

  const progressPercent =
    totalSentences > 0 ? (currentIndex / totalSentences) * 100 : 0;
  const analyticsContext = useMemo(
    () => buildSentenceStudyAnalyticsContext(analyticsSourceId),
    [analyticsSourceId],
  );

  return (
    <div className="fixed inset-x-0 bottom-0 top-[var(--lumoralingo-titlebar-height,0px)] flex flex-col bg-surface-canvas text-text-primary font-mono overflow-hidden">
      {/* Background Ambient */}
      <div className="fixed inset-0 pointer-events-none z-0">
        <div className="absolute top-0 right-0 w-[600px] h-[600px] bg-action-primary-bg/5 blur-[120px] rounded-full" />
        <div className="absolute bottom-0 left-0 w-[600px] h-[600px] bg-action-secondary-bg/5 blur-[120px] rounded-full" />
        <div className="absolute inset-0 bg-[url('/noise.svg')] opacity-[0.03]" />
      </div>

      {/* Header */}
      <header className="relative z-[60] flex-shrink-0 h-14 md:h-16 border-b border-border flex items-center justify-between px-4 md:px-8 bg-surface-canvas/80 backdrop-blur-xl">
        <button
          onClick={onBack}
          className="flex items-center gap-2 text-text-secondary hover:text-text-primary transition-colors group px-3 py-1.5 rounded-lg hover:bg-surface-cardHover"
        >
          <BackChevronIcon className="w-4 h-4 transition-transform ltr:group-hover:-translate-x-1 rtl:group-hover:translate-x-1" />
          <span className="text-xs font-bold uppercase tracking-widest">
            {t("learning:sentenceStudy.studying.exit")}
          </span>
        </button>

        <div className="text-[10px] font-mono font-bold tracking-widest text-text-muted border border-border px-3 py-1 rounded-full bg-surface-card">
          {t("learning:sentenceStudy.studying.progressPosition", {
            current: formatter.formatNumber(currentIndex + 1),
            total: formatter.formatNumber(totalSentences),
          })}
        </div>
      </header>

      {/* Progress Bar */}
      <div className="relative z-10 flex-shrink-0 h-[3px] bg-border/60">
        <div
          className="h-full bg-gradient-to-r from-action-primary-bg to-action-secondary-bg transition-all duration-500 ease-out shadow-[0_0_10px_rgba(var(--color-action-primary-bg-rgb),0.5)]"
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      {/* Main Content Area - Centered when idle, top-aligned when showing content */}
      <main className="relative z-10 flex-1 overflow-y-auto custom-scrollbar min-h-0">
        <div
          className={`min-h-full flex flex-col items-center p-4 md:p-8 pb-32 ${simplifiedText || simplificationError || isSimplifying ? "justify-start pt-8 md:pt-12" : "justify-center"}`}
        >
          {/* Main Sentence Card */}

          <div className="max-w-3xl w-full bg-surface-card backdrop-blur-xl border border-border rounded-2xl shadow-card overflow-hidden ring-1 ring-border/50">
            {/* Card Header (Review Mode Style) */}
            <div className="px-4 md:px-6 py-3 md:py-4 border-b border-border flex items-center justify-between bg-surface-card gap-2">
              {/* Left: Progress/Label */}
              <div className="flex items-center gap-3">
                <span className="text-[10px] font-bold text-action-primary-bg uppercase tracking-widest font-mono">
                  {t("learning:sentenceStudy.studying.sentenceNumber", {
                    number: formatter.formatNumber(currentIndex + 1),
                  })}
                </span>
                {isSimplifying && (
                  <span className="flex items-center gap-1.5 px-2 py-0.5 bg-action-primary-bg/10 text-action-primary-bg border border-action-primary-bg/20 rounded-full text-[9px] uppercase font-bold tracking-wide animate-pulse">
                    <div className="w-1.5 h-1.5 bg-action-primary-bg rounded-full" />
                    {t("learning:sentenceStudy.studying.simplifying")}
                  </span>
                )}
              </div>

              {/* Right: Actions */}
              <div className="flex flex-wrap items-center justify-end gap-1 sm:gap-2 min-w-0">
                {/* Undo Button */}
                {currentIndex > 0 && (
                  <button
                    onClick={() => {
                      trackEvent({
                        event_name: "sentence_study_undo",
                        module: "sentence_study",
                        action: "undo",
                        ...analyticsContext,
                      });
                      onUndo();
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-bold text-text-secondary hover:text-text-primary transition-colors rounded-lg hover:bg-surface-raisedHover border border-transparent hover:border-border uppercase tracking-wider"
                    title={t(
                      "learning:sentenceStudy.studying.previousSentenceUndo",
                    )}
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span className="hidden sm:inline">
                      {t("learning:sentenceStudy.studying.undo")}
                    </span>
                  </button>
                )}

                {/* Context Toggle */}
                {prevSentence && (
                  <button
                    onClick={() => onContextVisibilityChanged?.(!showContext)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-bold transition-all rounded-lg border uppercase tracking-wider ${
                      showContext
                        ? "bg-status-info-fg/10 text-status-info-fg border-status-info-fg/30 shadow-[0_0_10px_rgba(var(--color-status-info-fg-rgb),0.1)]"
                        : "text-text-secondary hover:text-text-primary border-transparent hover:bg-surface-raisedHover hover:border-border"
                    }`}
                  >
                    <BookOpen className="w-3 h-3" />
                    <span className="hidden sm:inline">
                      {t("learning:sentenceStudy.studying.context")}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {/* Expandable Context Panel */}
            {showContext && prevSentence && (
              <div className="px-6 md:px-8 py-4 md:py-6 bg-surface-raised border-b border-border animate-in slide-in-from-top-2 duration-300">
                <div className="text-[9px] font-bold text-text-muted uppercase tracking-[0.2em] mb-3">
                  {t("learning:sentenceStudy.studying.previousSentence")}
                </div>
                <p className="font-serif text-base md:text-lg text-text-secondary leading-relaxed italic">
                  {prevSentence.text}
                </p>
              </div>
            )}

            {/* Current Sentence Content */}
            <div
              ref={sentenceContainerRef}
              className="p-6 md:p-12 font-serif text-xl md:text-3xl leading-relaxed text-start select-text relative"
              onClick={(e) => {
                const target = e.target as HTMLElement;
                const word = target.dataset?.word;
                const keyWord = target.dataset?.keyWord;
                if (word) {
                  trackEvent({
                    event_name: "sentence_study_word_click",
                    module: "sentence_study",
                    action: "click",
                    ...analyticsContext,
                    attributes: {
                      token_kind: word.includes(" ") ? "phrase" : "word",
                      has_keyword_hint: Boolean(keyWord),
                    },
                  });
                  onWordClick(
                    word.toLowerCase(),
                    currentSentence?.text || "",
                    keyWord,
                  );
                }
              }}
            >
              {currentSentence ? (
                <MemoizedSentence
                  text={currentSentence.text}
                  highlightSet={highlightSet}
                  studyWordSet={globalDifficultWords}
                  studyPhraseSet={globalDifficultPhrases}
                  wordbookPhraseSet={wordbookPhraseSet}
                  knownWords={knownWords}
                  showHighlights={true}
                  collocations={visibleCollocations}
                />
              ) : (
                <span className="text-text-muted italic">
                  {t("learning:sentenceStudy.studying.noSentence")}
                </span>
              )}
            </div>

            {/* Word clicks indicator */}
            {wordClicks.length > 0 && (
              <div className="px-8 pb-6 border-t border-border pt-4">
                <div className="flex flex-wrap gap-2 items-center justify-center">
                  <span className="text-[9px] font-bold text-text-muted uppercase tracking-widest me-2">
                    {t("learning:sentenceStudy.studying.inspected")}
                  </span>
                  {wordClicks.map((word, idx) => (
                    <span
                      key={idx}
                      className="text-xs text-action-primary-bg/70 font-mono bg-action-primary-bg/5 px-2 py-0.5 rounded border border-action-primary-bg/10"
                    >
                      {word}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Simplified version */}
            <ExplanationCard
              simplifiedText={simplifiedText}
              simplifyStage={simplifyStage}
              isSimplifying={isSimplifying}
              errorMessage={simplificationError}
              onSimplifiedResponse={onSimplifiedResponse}
              onRetry={onRetryExplanation ?? onUnclear}
            />
          </div>
        </div>
      </main>

      {/* Fixed Bottom Action Buttons - hidden when explanation is showing */}
      {!isSimplifying && !simplifiedText && !simplificationError && (
        <footer
          className={`flex-shrink-0 p-6 border-t border-border bg-surface-canvas/80 backdrop-blur-xl relative z-20 ${currentEpisode ? "pb-32" : ""}`}
        >
          <div className="max-w-2xl mx-auto flex flex-wrap justify-center gap-4">
            <button
              onClick={() => {
                trackEvent({
                  event_name: "sentence_study_response",
                  module: "sentence_study",
                  action: "clear",
                  ...analyticsContext,
                });
                onClear();
              }}
              className="flex-1 flex items-center justify-center gap-3 px-8 py-4 bg-action-primary-bg text-text-inverse font-bold uppercase text-sm tracking-widest hover:bg-action-primary-bg/90 hover:scale-[1.02] active:scale-[0.98] transition-all touch-manipulation rounded-xl shadow-[0_0_20px_rgba(var(--color-action-primary-bg-rgb),0.3)] hover:shadow-[0_0_30px_rgba(var(--color-action-primary-bg-rgb),0.5)]"
            >
              <CheckCircle className="w-5 h-5" />
              {t("learning:sentenceStudy.studying.clear")}
            </button>
            <button
              onClick={() => {
                trackEvent({
                  event_name: "sentence_study_response",
                  module: "sentence_study",
                  action: "unclear",
                  ...analyticsContext,
                });
                onUnclear();
              }}
              className="flex-1 flex items-center justify-center gap-3 px-8 py-4 border border-border bg-surface-card text-text-primary font-bold uppercase text-sm tracking-widest hover:bg-surface-raisedHover hover:border-border-hover active:scale-[0.98] transition-all touch-manipulation rounded-xl backdrop-blur-md"
            >
              <HelpCircle className="w-5 h-5 text-status-warning-fg" />
              {t("learning:sentenceStudy.studying.unclear")}
            </button>
          </div>
        </footer>
      )}
    </div>
  );
};

export default StudyingView;
