import {
  isLearningLanguage,
  type SourceRange,
} from "@noquitlingo/language-core";
import {
  isReadingLookupEligible,
  resolveReadingLookupSelection,
  normalizeReadingLookupText,
} from "@noquitlingo/shared";

export interface ReadingClickElementLike {
  dataset?: Record<string, string | undefined>;
  parentElement?: ReadingClickElementLike | null;
}

export type ReadingClickAction =
  | {
      type: "sentence";
      sentence: string;
      unclearChoice?: string;
      sentenceIndex?: number;
      help?: boolean;
      select?: boolean;
    }
  | {
      type: "word";
      word: string;
      sentence: string;
      keyWord?: string;
      selection?: SourceRange;
      sentenceIndex?: number;
    };

function parseSentenceIndex(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value.trim())) return undefined;
  const index = Number(value);
  return Number.isSafeInteger(index) && index >= 0 ? index : undefined;
}

export function resolveReadingClickAction(
  target: ReadingClickElementLike | null,
  currentTarget: ReadingClickElementLike | null,
): ReadingClickAction | null {
  if (!target) {
    return null;
  }

  let el: ReadingClickElementLike | null = target;
  let wordElement: ReadingClickElementLike | null = null;
  let unclearElement: ReadingClickElementLike | null = null;
  let reviewElement: ReadingClickElementLike | null = null;
  let sentenceElement: ReadingClickElementLike | null = null;
  let help = false;
  while (el && el !== currentTarget) {
    if (!wordElement && el.dataset?.word) {
      wordElement = el;
    }
    if (el.dataset?.sentenceHelp === "true") help = true;
    if (!reviewElement && el.dataset?.reviewSelectable === "true")
      reviewElement = el;
    if (
      wordElement &&
      !sentenceElement &&
      (el.dataset?.sentenceIdx !== undefined ||
        el.dataset?.reviewSentenceIdx !== undefined)
    )
      sentenceElement = el;
    if (!unclearElement && el.dataset?.unclearSentence === "true")
      unclearElement = el;
    el = el.parentElement ?? null;
  }

  const wordDataset = wordElement?.dataset;
  const word = wordDataset?.word;
  const language = wordDataset?.learningLanguage;
  if (language !== undefined && !isLearningLanguage(language)) return null;
  const eligible = word && isReadingLookupEligible(word, language);
  if (reviewElement && (help || !eligible)) {
    const index = parseSentenceIndex(reviewElement.dataset?.reviewSentenceIdx);
    const sentence = reviewElement.dataset?.sentenceText;
    if (!sentence || index === undefined) return null;
    return {
      type: "sentence",
      sentence,
      sentenceIndex: index,
      help,
      select: true,
    };
  }
  if (!eligible) {
    const sentenceText = unclearElement?.dataset?.sentenceText;
    if (!sentenceText) {
      return null;
    }
    return {
      type: "sentence",
      sentence: sentenceText,
      unclearChoice: unclearElement?.dataset?.unclearChoice,
    };
  }

  if (!wordDataset || !word) return null;
  const sentence = wordDataset.sentence || "";
  const start = parseSentenceIndex(wordDataset.wordStart);
  const end = parseSentenceIndex(wordDataset.wordEnd);
  const positioned =
    wordDataset.wordStart !== undefined || wordDataset.wordEnd !== undefined;
  if (positioned && (start === undefined || end === undefined || !sentence))
    return null;
  const selection = sentence
    ? resolveReadingLookupSelection(
        sentence,
        word,
        start !== undefined && end !== undefined
          ? { start, end, groupStart: start }
          : undefined,
        { learningLanguage: language, revision: wordDataset.wordRevision },
      )
    : null;
  if (sentence && (!selection || (positioned && selection.end !== end)))
    return null;
  const sentenceIndex =
    sentence && sentenceElement?.dataset?.sentenceText === sentence
      ? parseSentenceIndex(
          sentenceElement.dataset.reviewSentenceIdx ??
            sentenceElement.dataset.sentenceIdx,
        )
      : undefined;
  return {
    type: "word",
    word: normalizeReadingLookupText(word, language),
    ...(positioned && selection ? { selection } : {}),
    sentence,
    keyWord: wordDataset.keyWord || undefined,
    ...(sentenceIndex === undefined ? {} : { sentenceIndex }),
  };
}
