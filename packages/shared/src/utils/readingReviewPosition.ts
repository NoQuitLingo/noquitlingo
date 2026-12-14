import {
  matchEntries,
  type SourceRange,
  type TextOrigin,
} from "@lumoralingo/language-core";

export interface ReadingReviewTarget {
  kind: "word" | "phrase" | "sentence";
  text: string;
  sentenceText: string;
  /** UTF-16 coordinates in the validated canonical sentence, never server guesses. */
  range: SourceRange | null;
}

/** An admitted lexical target belongs to the sentence, not an ordinal.
 * Repeated matches share that target. Never infer an inflection or substring. */
export function resolveReadingReviewTarget(
  sentenceText: string,
  kind: ReadingReviewTarget["kind"],
  text: string,
  options: Pick<TextOrigin, "learningLanguage" | "revision"> = {},
): ReadingReviewTarget {
  const range =
    kind === "sentence"
      ? null
      : (matchEntries(
          sentenceText,
          kind === "word"
            ? { words: [text], phrases: [] }
            : { words: [], phrases: [text] },
          options,
        )[0] ?? null);
  return { kind, text, sentenceText, range };
}
