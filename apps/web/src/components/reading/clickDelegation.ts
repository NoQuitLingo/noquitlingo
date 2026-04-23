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
  while (el && el !== currentTarget) {
    if (el.dataset?.unclearSentence === "true") {
      if (!target.dataset?.word) {
        const sentenceText = el.dataset.sentenceText;
        if (!sentenceText) {
          return null;
        }

        return {
          type: "sentence",
          sentence: sentenceText,
          unclearChoice: el.dataset.unclearChoice,
        };
      }
      break;
    }
    el = el.parentElement ?? null;
  }

  const word = target.dataset?.word;
  if (!word) {
    return null;
  }

  return {
    type: "word",
    word: word.toLowerCase(),
    sentence: target.dataset?.sentence || "",
    keyWord: target.dataset?.keyWord || undefined,
  };
}
