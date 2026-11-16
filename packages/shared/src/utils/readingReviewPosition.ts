import { canonicalizeLexicalText } from "./lexicalIdentity";

export interface ReadingReviewTarget {
  kind: "word" | "phrase" | "sentence";
  text: string;
  sentenceText: string;
  /** UTF-16 coordinates in the validated canonical sentence, never server guesses. */
  range: { start: number; end: number } | null;
}

// Literal positioning is independent of the dictionary's Latin-only eligibility.
// Keep internal apostrophes/hyphens within a whole token, like reader highlights.
const REVIEW_TOKEN_PATTERN =
  /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu;
const reviewTokens = (text: string) =>
  Array.from(text.matchAll(REVIEW_TOKEN_PATTERN), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    key: canonicalizeLexicalText(match[0]),
  }));

/** The target owns a lexical identity within one canonical sentence, not an
 * occurrence ordinal. Repeated matches share that target: position the first
 * actual matching occurrence. A missing lexical match still fails closed. */
export function resolveReadingReviewTarget(
  sentenceText: string,
  kind: ReadingReviewTarget["kind"],
  text: string,
): ReadingReviewTarget {
  const target: ReadingReviewTarget = { kind, text, sentenceText, range: null };
  if (kind === "sentence") return target;
  const key = canonicalizeLexicalText(text);
  const query = reviewTokens(text);
  const runs = reviewTokens(sentenceText);
  if (!key || !query.length) return target;
  for (let index = 0; index + query.length <= runs.length; index++) {
    const start = runs[index].start;
    const end = runs[index + query.length - 1].end;
    // Phrases follow the reader's adjacent whole-token highlighting rule. Keep
    // source punctuation inside the real range; never stem or skip words.
    const matches =
      kind === "word"
        ? canonicalizeLexicalText(sentenceText.slice(start, end)) === key
        : query.every(
            (token, offset) => token.key === runs[index + offset].key,
          );
    if (matches) return { ...target, range: { start, end } };
  }
  return target;
}
