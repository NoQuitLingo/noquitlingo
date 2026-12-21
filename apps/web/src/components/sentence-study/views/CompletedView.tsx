/**
 * CompletedView - Article completion summary
 * Shows stats and full article with highlighted lookups and unclear sentences
 * Clicking unclear sentences opens SentenceInspector for explanations
 */
import { useI18n } from "@lumoralingo/i18n/react";
import { BackChevronIcon } from "../../ui/DirectionalIcons";
import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { CheckCircle, BookMarked, Trophy } from "lucide-react";
import SentenceInspector from "../../reading/SentenceInspector";
import { getGapTypeInfo, DIFFICULTY_CHOICES } from "../constants";
import { usePodcast } from "../../../context/PodcastContext";
import type { SentenceStudyHighlights } from "@lumoralingo/shared";

interface Progress {
  studied_count: number;
  clear_count: number;
}

interface UnclearSentenceInfo {
  sentence_index: number;
  unclear_choice?: string | null;
}

interface ArticleData {
  id?: string;
  title?: string;
}

interface SentenceItem {
  text: string;
}

interface CompletedViewProps {
  article: ArticleData | null;
  contentLanguage: string;
  sentences?: Array<string | SentenceItem>;
  studyHighlights: SentenceStudyHighlights;
  progress: Progress;
  onBack: () => void;
  onWordClick?: (word: string, sentence: string) => void;
  onAssistanceRequested?: (
    sentenceIndex: number,
    stage: number,
    trigger: "inspector_opened" | "stage_selected" | "go_deeper",
  ) => void;
}

// Get border/bg class based on unclear type
const getUnclearSentenceStyle = (unclearChoice?: string | null) => {
  const gapInfo = getGapTypeInfo(unclearChoice || "both");
  // Use slightly more vibrant/visible styles for the dark theme
  return `border-s-2 ${gapInfo.cssClasses.border} bg-surface-card ps-4`;
};

// HighlightedText subcomponent
const HighlightedText = ({
  text,
  highlights = [],
  onWordClick,
}: {
  text: string;
  highlights?: string[];
  onWordClick?: (word: string, sentence: string) => void;
}) => {
  if (!highlights || highlights.length === 0) {
    return <span>{text}</span>;
  }

  const pattern = highlights
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const regex = new RegExp(`\\b(${pattern})\\b`, "gi");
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
            className="bg-action-primary-bg/20 text-action-primary-bg px-1 rounded cursor-pointer hover:bg-action-primary-bg/40 transition-colors"
            onClick={(e) => {
              e.stopPropagation();
              onWordClick?.(part, text);
            }}
          >
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        );
      })}
    </>
  );
};

const CompletedView = ({
  article,
  contentLanguage,
  sentences = [],
  studyHighlights,
  progress,
  onBack,
  onWordClick,
  onAssistanceRequested,
}: CompletedViewProps) => {
  const navigate = useNavigate();
  const { currentEpisode } = usePodcast();
  const { t, formatter } = useI18n();
  // Sentence Inspector state
  const [selectedSentence, setSelectedSentence] = useState<string | null>(null);
  const [selectedSentenceInfo, setSelectedSentenceInfo] =
    useState<UnclearSentenceInfo | null>(null);

  const allHighlights = [
    ...(studyHighlights.word_clicks || []),
    ...(studyHighlights.phrase_clicks || []),
  ];

  // Build a map of sentence index -> unclear info for quick lookup
  const unclearMap: Record<number, UnclearSentenceInfo> = {};
  (studyHighlights.unclear_sentences || []).forEach((info) => {
    unclearMap[info.sentence_index] = info;
  });

  const unclearCount = studyHighlights.unclear_sentences?.length || 0;

  const clearRate =
    progress.studied_count > 0
      ? Math.round((progress.clear_count / progress.studied_count) * 100)
      : 0;

  // Handle sentence click for unclear sentences
  const handleSentenceClick = (
    sentence: string,
    unclearInfo: UnclearSentenceInfo,
  ) => {
    setSelectedSentence(sentence);
    setSelectedSentenceInfo(unclearInfo);
  };

  const closeSentenceInspector = () => {
    setSelectedSentence(null);
    setSelectedSentenceInfo(null);
  };

  return (
    <div className="relative flex h-safe-viewport-titlebar flex-col overflow-hidden bg-surface-canvas font-sans text-text-primary">
      {/* Background Ambience */}
      <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
      <div className="fixed inset-0 opacity-30 pointer-events-none">
        <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
      </div>
      <div
        className="fixed inset-0 opacity-[0.02] pointer-events-none"
        style={{
          backgroundImage: `linear-gradient(color-mix(in srgb, var(--color-border-default) 50%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--color-border-default) 50%, transparent) 1px, transparent 1px)`,
          backgroundSize: "80px 80px",
        }}
      />

      {/* Header */}
      <header className="relative z-10 flex h-16 items-center justify-between border-b border-border-default bg-surface-canvas/90 px-6 backdrop-blur-xl md:px-8">
        <button
          onClick={onBack}
          className="flex items-center gap-2 text-text-secondary hover:text-text-primary transition-colors group px-3 py-1.5 rounded-lg hover:bg-surface-cardHover"
        >
          <BackChevronIcon className="w-4 h-4 transition-transform ltr:group-hover:-translate-x-1 rtl:group-hover:translate-x-1" />
          <span className="text-xs font-bold uppercase tracking-wider">
            {t("learning:sentenceStudy.completed.back")}
          </span>
        </button>
        <div className="flex items-center gap-2 px-3 py-1 bg-action-primary-bg/10 border border-action-primary-bg/20 rounded-full">
          <CheckCircle className="w-4 h-4 text-action-primary-bg" />
          <span className="text-[10px] text-action-primary-bg uppercase tracking-widest font-bold">
            {t("learning:sentenceStudy.completed.status")}
          </span>
        </div>
      </header>

      {/* Main Content */}
      <main
        className={`relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-y-contain custom-scrollbar p-6 md:p-12 ${currentEpisode ? "pb-32" : ""}`}
      >
        <div className="max-w-4xl mx-auto space-y-12">
          {/* Hero Stats Section */}
          <div className="text-center space-y-6">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-action-primary-bg/10 border border-action-primary-bg/20 shadow-[0_0_30px_rgba(var(--color-action-primary-bg-rgb),0.2)] mb-2">
              <Trophy className="w-8 h-8 text-action-primary-bg" />
            </div>
            <h1 className="font-serif text-3xl md:text-5xl font-bold text-text-primary tracking-tight leading-tight">
              {article?.title}
            </h1>

            {/* Glass Stats Card */}
            <div className="grid grid-cols-3 gap-4 md:gap-8 p-6 md:p-8 bg-surface-card backdrop-blur-xl border border-border rounded-2xl shadow-soft max-w-2xl mx-auto">
              <div className="text-center space-y-1">
                <div className="text-3xl md:text-4xl font-bold text-text-primary font-serif">
                  {formatter.formatNumber(progress.studied_count)}
                </div>
                <div className="text-[10px] uppercase tracking-widest text-text-muted">
                  {t("learning:sentenceStudy.completed.sentences")}
                </div>
              </div>
              <div className="text-center space-y-1 relative">
                <div className="absolute inset-y-0 -left-4 md:-left-8 w-px bg-gradient-to-b from-transparent via-border to-transparent" />
                <div className="text-3xl md:text-4xl font-bold text-action-primary-bg font-serif">
                  {formatter.formatNumber(clearRate / 100, {
                    style: "percent",
                    maximumFractionDigits: 0,
                  })}
                </div>
                <div className="text-[10px] uppercase tracking-widest text-text-muted">
                  {t("learning:sentenceStudy.completed.clearRate")}
                </div>
                <div className="absolute inset-y-0 -right-4 md:-right-8 w-px bg-gradient-to-b from-transparent via-border to-transparent" />
              </div>
              <div className="text-center space-y-1">
                <div className="text-3xl md:text-4xl font-bold text-status-warning-fg font-serif">
                  {formatter.formatNumber(allHighlights.length)}
                </div>
                <div className="text-[10px] uppercase tracking-widest text-text-muted">
                  {t("learning:sentenceStudy.completed.lookups")}
                </div>
              </div>
            </div>
          </div>

          {/* Unclear Legend */}
          {unclearCount > 0 && (
            <div className="flex flex-wrap justify-center gap-4 text-[10px] font-mono uppercase tracking-widest text-text-muted">
              {DIFFICULTY_CHOICES.map((choice) => (
                <div
                  key={choice.id}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-border bg-surface-card"
                >
                  <span
                    className={`w-2 h-2 rounded-full ${choice.cssClasses.bg.replace("/10", "")} shadow-[0_0_8px_currentColor]`}
                  ></span>
                  <span>{t(choice.messageId)}</span>
                </div>
              ))}
            </div>
          )}

          {/* Full Article Review */}
          <div className="relative group">
            <div className="absolute -inset-1 bg-gradient-to-r from-action-primary-bg/20 to-action-secondary-bg/20 rounded-2xl blur opacity-20 group-hover:opacity-30 transition duration-1000" />
            <div className="relative p-8 md:p-10 bg-surface-card/95 backdrop-blur-xl border border-border rounded-2xl shadow-card">
              <div className="flex items-center gap-2 mb-6 text-xs text-action-primary-bg font-mono uppercase tracking-widest border-b border-border pb-4">
                <BookMarked className="w-4 h-4" />
                {t("learning:sentenceStudy.completed.reviewContent")}
              </div>

              <div className="font-serif text-lg leading-loose space-y-6 text-text-secondary">
                {sentences.map((sentence, idx) => {
                  const sentenceText =
                    typeof sentence === "string" ? sentence : sentence.text;
                  const unclearInfo = unclearMap[idx];
                  const isUnclear = !!unclearInfo;
                  const sentenceClass = isUnclear
                    ? `text-text-primary py-2 px-2 -mx-2 rounded transition-all cursor-pointer hover:bg-surface-raisedHover ${getUnclearSentenceStyle(unclearInfo.unclear_choice)}`
                    : "text-text-secondary";

                  return (
                    <p
                      key={idx}
                      className={sentenceClass}
                      onClick={
                        isUnclear
                          ? () => handleSentenceClick(sentenceText, unclearInfo)
                          : undefined
                      }
                      title={
                        isUnclear
                          ? t(
                              "learning:sentenceStudy.completed.explanationHint",
                            )
                          : undefined
                      }
                    >
                      <HighlightedText
                        text={sentenceText}
                        highlights={allHighlights}
                        onWordClick={onWordClick}
                      />
                    </p>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-col sm:flex-row justify-center gap-4 pt-4">
            <button
              onClick={() => {
                navigate(
                  `/reading?source_id=${encodeURIComponent(article?.id || "")}`,
                );
              }}
              className="flex items-center justify-center gap-3 px-8 py-4 bg-action-primary-bg text-text-inverse font-bold uppercase tracking-widest text-sm rounded-xl hover:bg-action-primary-bg/90 transition-all shadow-[0_0_20px_rgba(var(--color-action-primary-bg-rgb),0.3)] hover:shadow-[0_0_30px_rgba(var(--color-action-primary-bg-rgb),0.5)] active:scale-95"
            >
              <BookMarked className="w-4 h-4" />
              {t("learning:sentenceStudy.completed.readFullArticle")}
            </button>
            <button
              onClick={onBack}
              className="flex items-center justify-center gap-3 px-8 py-4 bg-surface-card border border-border text-text-primary font-bold uppercase tracking-widest text-sm rounded-xl hover:bg-surface-raisedHover hover:border-border-hover transition-all active:scale-95"
            >
              {t("learning:sentenceStudy.completed.backToLibrary")}
            </button>
          </div>
        </div>
      </main>

      {/* Sentence Inspector */}
      <SentenceInspector
        sentence={selectedSentence}
        contentLanguage={contentLanguage}
        unclearInfo={
          selectedSentenceInfo
            ? {
                ...selectedSentenceInfo,
                unclear_choice:
                  selectedSentenceInfo.unclear_choice ?? undefined,
              }
            : null
        }
        isOpen={!!selectedSentence}
        onClose={closeSentenceInspector}
        onAssistanceRequested={(stage, trigger) => {
          if (selectedSentenceInfo) {
            onAssistanceRequested?.(
              selectedSentenceInfo.sentence_index,
              stage,
              trigger,
            );
          }
        }}
      />
    </div>
  );
};

export default CompletedView;
