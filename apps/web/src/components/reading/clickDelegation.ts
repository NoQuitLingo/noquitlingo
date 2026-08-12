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
  while (el && el !== currentTarget) {
    if (!wordElement && el.dataset?.word) {
      wordElement = el;
    }
    if (el.dataset?.unclearSentence === "true") {
      unclearElement = el;
      break;
    }
    el = el.parentElement ?? null;
  }

  const word = wordElement?.dataset?.word;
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
