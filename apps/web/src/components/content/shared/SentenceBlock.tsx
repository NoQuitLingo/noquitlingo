import React, { memo, useContext, useMemo } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  buildReadingSentenceSpans,
  isReadingStudyEmphasized,
  ReadingTextContext,
  ReadingWordWiseContext,
  splitReadingLookupRuns,
} from "@noquitlingo/shared";
import { ReadingWordWiseTips } from "../../reading/ReadingWordWiseTips";
import type { SentenceBlockProps } from "../types";
import { renderInlineTextRange } from "./richText";

// 不清楚句子样式
const getUnclearSentenceClass = (unclearChoice?: string): string => {
  switch (unclearChoice) {
    case "vocabulary":
      return "border-s-4 border-category-reading-border bg-category-reading-bg/5 ps-2 -ms-2";
    case "grammar":
      return "border-s-4 border-category-sentenceStudy-border bg-category-sentenceStudy-bg/5 ps-2 -ms-2";
    case "both":
      return "border-s-4 border-category-podcast-border bg-category-podcast-bg/5 ps-2 -ms-2";
    default:
      return "";
  }
};

// Set 比较函数
const areSetsEqual = (setA?: Set<string>, setB?: Set<string>): boolean => {
  if (setA === setB) return true;
  if (!setA || !setB) return false;
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
};

// Props 比较函数
const arePropsEqual = (
  prev: SentenceBlockProps,
  next: SentenceBlockProps,
): boolean => {
  if (prev.text !== next.text) return false;
  if (
    prev.sentenceIndex !== next.sentenceIndex ||
    prev.reviewSelectable !== next.reviewSelectable ||
    prev.reviewSelected !== next.reviewSelected
  )
    return false;
  if (prev.showHighlights !== next.showHighlights) return false;
  if (!areSetsEqual(prev.highlightSet, next.highlightSet)) return false;
  if (!areSetsEqual(prev.studyWordSet, next.studyWordSet)) return false;
  if (!areSetsEqual(prev.studyPhraseSet, next.studyPhraseSet)) return false;
  if (!areSetsEqual(prev.emphasizedStudyWordSet, next.emphasizedStudyWordSet))
    return false;
  if (
    !areSetsEqual(prev.emphasizedStudyPhraseSet, next.emphasizedStudyPhraseSet)
  )
    return false;
  if (!areSetsEqual(prev.wordbookPhraseSet, next.wordbookPhraseSet))
    return false;
  if (!areSetsEqual(prev.knownWords, next.knownWords)) return false;
  if (prev.collocations !== next.collocations) return false;
  if (prev.unclearInfo !== next.unclearInfo) return false;
  if (prev.interactiveWords !== next.interactiveWords) return false;
  if (prev.interactiveLookupScope !== next.interactiveLookupScope) return false;
  if (prev.compactSpacing !== next.compactSpacing) return false;
  if (prev.inline !== next.inline) return false;
  if (prev.inlineSpans !== next.inlineSpans) return false;
  return true;
};

export const SentenceBlock = memo(function SentenceBlock({
  text,
  sentenceIndex,
  reviewSelectable = false,
  reviewSelected = false,
  highlightSet,
  studyWordSet,
  studyPhraseSet,
  emphasizedStudyWordSet,
  emphasizedStudyPhraseSet,
  wordbookPhraseSet,
  knownWords,
  showHighlights = true,
  collocations,
  unclearInfo,
  interactiveWords = true,
  interactiveLookupScope = "all",
  compactSpacing = false,
  inline = false,
  inlineSpans,
}: SentenceBlockProps) {
  const { t } = useI18n();
  const sentenceText = text || "";
  const wordWise = useContext(ReadingWordWiseContext);

  const { learningLanguage, revision } = useContext(ReadingTextContext) ?? {};

  const rendered = useMemo(() => {
    const terms = new Set<string>();
    const collocationTerms = new Set<string>();
    const spans = buildReadingSentenceSpans({
      text: sentenceText,
      learningLanguage,
      revision,
      highlightSet,
      studyWordSet,
      studyPhraseSet,
      wordbookPhraseSet,
      knownWords,
      showHighlights,
      collocations,
      preserveWordBoundaries: false,
    });

    const nodes = spans.map((span) => {
      const { start, end, variant, lookupText, keyWord, detected } = span;
      const key = `source-${start}`;
      const rich = (from = start, to = end) =>
        renderInlineTextRange(
          sentenceText,
          inlineSpans,
          from,
          to,
          `${key}-${from}`,
        );
      if (variant === "plain" || learningLanguage === null)
        return <span key={key}>{rich()}</span>;

      const highlighted = variant !== "word";
      const acceptsLookup = interactiveLookupScope === "all" || highlighted;
      const canLookup = !!lookupText && interactiveWords && acceptsLookup;
      const expose =
        interactiveLookupScope === "all" || (interactiveWords && acceptsLookup);
      const sourceAttributes = (
        word: string | undefined,
        from: number,
        to: number,
      ) =>
        expose && word
          ? {
              "data-word": word,
              "data-sentence": sentenceText,
              "data-key-word": keyWord,
              "data-word-start": from,
              "data-word-end": to,
              "data-word-revision": revision,
              "data-learning-language": learningLanguage,
            }
          : {};
      if (canLookup && highlighted) {
        (variant === "collocation" ? collocationTerms : terms).add(lookupText);
      }

      const studied = variant === "study-word" || variant === "study-phrase";
      const emphasized =
        studied &&
        isReadingStudyEmphasized(
          lookupText ?? span.text,
          variant,
          emphasizedStudyWordSet,
          emphasizedStudyPhraseSet,
          learningLanguage,
        );
      const imported = variant === "wordbook-phrase" || variant === "vocab";
      const phrase =
        variant === "wordbook-phrase" || variant === "study-phrase";
      const className = [
        canLookup && "reading-word cursor-pointer",
        canLookup &&
          (variant === "word"
            ? "hover:text-action-primary-bg"
            : "hover:text-text-primary"),
        phrase ? "px-1 py-0.5 rounded" : "px-0.5",
        studied &&
          "study-highlight study-highlight-warm text-text-primary rounded",
        emphasized && "study-highlight-emphasized",
        imported &&
          "text-text-primary border-b-[1.5px] border-dotted border-action-primary-bg/70 bg-action-primary-bg/5",
        variant === "vocab" && "rounded-[2px]",
        variant === "collocation" &&
          "border-b-[1.5px] border-solid border-text-primary/70",
      ]
        .filter(Boolean)
        .join(" ");

      // An opaque mixed-script host can still contain an actionable processor
      // run. Map it back to the same sentence, even across rich-text leaves.
      const runs = lookupText
        ? []
        : splitReadingLookupRuns(span.text, { learningLanguage });
      const content = runs.some((run) => run.lookupText)
        ? runs.map((run) => (
            <span
              key={run.start}
              {...sourceAttributes(
                run.lookupText,
                start + run.start,
                start + run.end,
              )}
              className={
                run.lookupText && interactiveWords && acceptsLookup
                  ? "reading-word cursor-pointer hover:text-action-primary-bg"
                  : undefined
              }
            >
              {rich(start + run.start, start + run.end)}
            </span>
          ))
        : rich();

      return (
        <span
          key={key}
          {...sourceAttributes(lookupText, start, end)}
          data-lexical-highlight={studied || imported ? "true" : undefined}
          data-collocation={detected ? "true" : undefined}
          data-study-phrase={
            variant === "study-phrase" && !detected ? "true" : undefined
          }
          data-wordbook-phrase={
            variant === "wordbook-phrase" ? "true" : undefined
          }
          className={className}
          title={
            !canLookup
              ? undefined
              : detected
                ? studied
                  ? `Studying + detected collocation: ${span.text}`
                  : `Phrase: ${span.text}`
                : imported
                  ? "From your imported wordbook"
                  : studied
                    ? phrase
                      ? "You looked this phrase up during study"
                      : "You looked this up during study"
                    : undefined
          }
        >
          {content}
        </span>
      );
    });

    return {
      nodes,
      terms: [...terms],
      collocationTerms: [...collocationTerms],
    };
  }, [
    sentenceText,
    learningLanguage,
    revision,
    showHighlights,
    highlightSet,
    studyWordSet,
    studyPhraseSet,
    wordbookPhraseSet,
    knownWords,
    collocations,
    emphasizedStudyWordSet,
    emphasizedStudyPhraseSet,
    interactiveWords,
    interactiveLookupScope,
    inlineSpans,
  ]);

  if (!text) return null;

  // Paragraph owners supply spacing; sentence interactions stay inline.
  const Container = inline ? "span" : "p";
  const spacingClass = inline ? "" : compactSpacing ? "mb-1" : "mb-6";
  const sentenceClass = unclearInfo
    ? `${spacingClass} cursor-pointer hover:bg-opacity-20 break-words [overflow-wrap:anywhere] ${getUnclearSentenceClass(unclearInfo.unclear_choice)}`
    : `${spacingClass} break-words [overflow-wrap:anywhere]`;

  return (
    <Container
      dir="ltr"
      className={`${sentenceClass} ${wordWise && !inline ? "reading-wordwise-paragraph" : ""} ${reviewSelected ? "rounded bg-action-primary-bg/5" : ""}`}
      title={
        unclearInfo
          ? `❓ Click to see explanation (${unclearInfo.unclear_choice || "unclear"})`
          : undefined
      }
      data-review-selectable={reviewSelectable ? "true" : undefined}
      data-review-sentence-idx={reviewSelectable ? sentenceIndex : undefined}
      data-unclear-sentence={unclearInfo ? "true" : undefined}
      data-sentence-text={
        unclearInfo || reviewSelectable ? sentenceText : undefined
      }
      data-unclear-choice={unclearInfo?.unclear_choice}
    >
      {rendered.nodes}
      {reviewSelected ? (
        <button
          type="button"
          data-sentence-help="true"
          aria-label={t("learning:reviewWorkspace.help")}
          className="ms-1 inline-flex h-6 w-6 items-center justify-center rounded-full border border-action-primary-bg/30 align-super font-sans text-xs font-semibold text-action-primary-bg hover:bg-action-primary-bg/10"
        >
          ?
        </button>
      ) : null}
      {wordWise && learningLanguage !== null ? (
        <ReadingWordWiseTips
          sentence={sentenceText}
          terms={rendered.terms}
          collocationTerms={rendered.collocationTerms}
        />
      ) : null}
    </Container>
  );
}, arePropsEqual);

export default SentenceBlock;
