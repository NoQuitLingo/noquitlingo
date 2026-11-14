import {
  isReadingLookupEligible,
  normalizeReadingLookupText,
} from "@lumoralingo/shared";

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
    };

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
  let help = false;
  while (el && el !== currentTarget) {
    if (!wordElement && el.dataset?.word) {
      wordElement = el;
    }
    if (el.dataset?.sentenceHelp === "true") help = true;
    if (el.dataset?.reviewSelectable === "true") reviewElement = el;
    if (el.dataset?.unclearSentence === "true") {
      unclearElement = el;
      break;
    }
    el = el.parentElement ?? null;
  }

  const word = wordElement?.dataset?.word;
  if (reviewElement && (help || !word || !isReadingLookupEligible(word))) {
    const index = Number(reviewElement.dataset?.reviewSentenceIdx);
    const sentence = reviewElement.dataset?.sentenceText;
    if (!sentence || !Number.isSafeInteger(index) || index < 0) return null;
    return {
      type: "sentence",
      sentence,
      sentenceIndex: index,
      help,
      select: true,
    };
  }
  if (!word || !isReadingLookupEligible(word)) {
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

  const wordDataset = wordElement?.dataset;
  if (!wordDataset) {
    return null;
  }

  return {
    type: "word",
    word: normalizeReadingLookupText(word),
    sentence: wordDataset.sentence || "",
    keyWord: wordDataset.keyWord || undefined,
  };
}
