import {
  canonicalizeText,
  identifyLexicalItem,
  matchEntries,
  resolveSelection,
  tokenize,
  type LearningLanguage,
  type SourceRange,
  type TextOrigin,
} from "@noquitlingo/language-core";

/** Validate the entire page before reducing item counts or known-word sets.
 * Dropping individual foreign rows would also corrupt the next page offset. */
export function assertReadingLookupPage(
  rows: unknown,
  language: LearningLanguage,
) {
  if (!Array.isArray(rows)) throw new Error("invalid_lookup_history");
  for (const row of rows) {
    if (
      !row ||
      typeof row.word !== "string" ||
      row.learning_language !== language
    )
      throw new Error("invalid_lookup_history");
    const identity = identifyLexicalItem(row.word, language);
    if (
      row.item_type !== identity.itemType ||
      row.canonical_text !== identity.canonicalText
    )
      throw new Error("invalid_lookup_history");
  }
}

export interface ReadingLookupRun {
  text: string;
  start: number;
  end: number;
  lookupText?: string;
}

export const normalizeReadingLookupText = (
  value: string,
  language?: LearningLanguage,
): string => canonicalizeText(value || "", language);

const hasLetter = /\p{L}/u;

// A processor may leave unsupported scripts inert. A phrase must not hide
// such letters in the gaps between its actionable tokens.
function hasUnprocessedLetters(value: string, language?: LearningLanguage) {
  let cursor = 0;
  for (const token of tokenize(value, { learningLanguage: language })) {
    if (hasLetter.test(value.slice(cursor, token.start))) return true;
    cursor = token.end;
  }
  return hasLetter.test(value.slice(cursor));
}

export const isReadingLookupEligible = (
  value: string,
  language?: LearningLanguage,
): boolean => hasLetter.test(value) && !hasUnprocessedLetters(value, language);

export interface VisualTextSegment extends SourceRange {
  token?: string;
  canonicalText?: string;
}

/** Token chooser / text-layer adapter. Preserve the original node/region,
 * separators and repeated occurrences, independently of display cleanup. */
export function splitVisualTextSegments(
  text: string,
  options: TextOrigin = {},
): VisualTextSegment[] {
  const source = { origin: "ocr-region", ...options };
  const result: VisualTextSegment[] = [];
  let cursor = 0;
  for (const token of tokenize(text, source)) {
    if (cursor < token.start)
      result.push(resolveSelection(text, cursor, token.start, source)!);
    result.push({ ...token, token: token.text });
    cursor = token.end;
  }
  if (cursor < text.length)
    result.push(resolveSelection(text, cursor, text.length, source)!);
  return result;
}

/** Only the processor's whole tokens are actionable. Adjacent inert runs are
 * combined for presentation, never normalized before computing offsets. */
export const splitReadingLookupRuns = (
  text: string,
  options: TextOrigin = {},
): ReadingLookupRun[] => {
  const runs: ReadingLookupRun[] = [];
  let cursor = 0;
  for (const { start, end, text: candidate, canonicalText } of tokenize(
    text,
    options,
  )) {
    if (!hasLetter.test(candidate)) continue;
    if (start > cursor)
      runs.push({ text: text.slice(cursor, start), start: cursor, end: start });
    runs.push({ text: candidate, start, end, lookupText: canonicalText });
    cursor = end;
  }
  if (cursor < text.length)
    runs.push({ text: text.slice(cursor), start: cursor, end: text.length });
  return runs;
};

/** Decorated phrases can have separate text, punctuation and spacer hosts. */
export const resolveReadingLookupText = (
  displayText: string,
  preferredLookupText?: string | null,
  learningLanguage?: LearningLanguage,
): string | undefined => {
  if (hasUnprocessedLetters(displayText, learningLanguage)) return undefined;
  if (
    preferredLookupText &&
    isReadingLookupEligible(preferredLookupText, learningLanguage)
  )
    return normalizeReadingLookupText(preferredLookupText, learningLanguage);
  const lookupRuns = splitReadingLookupRuns(displayText, {
    learningLanguage,
  }).filter((run) => run.lookupText);
  return lookupRuns.length === 1 ? lookupRuns[0].lookupText : undefined;
};

/** Recover the source occurrence, not the first equal key in the sentence.
 * Inline style fragments and phrase spacers may occupy only part of a hit. */
export function resolveReadingLookupSelection(
  sentence: string,
  lookup: string,
  fragment?: { start: number; end: number; groupStart?: number },
  options: TextOrigin = {},
): SourceRange | null {
  if (!isReadingLookupEligible(lookup, options.learningLanguage)) return null;
  if (fragment) {
    const { start, end } = fragment;
    if (start >= end) return null;
    try {
      resolveSelection(sentence, start, end, options);
    } catch (error) {
      if (error instanceof RangeError) return null;
      throw error;
    }
  }
  const { itemType } = identifyLexicalItem(lookup, options.learningLanguage);
  const matches = matchEntries(
    sentence,
    itemType === "word"
      ? { words: [lookup], phrases: [] }
      : { words: [], phrases: [lookup] },
    options,
  );
  return (
    matches.find(
      (hit) =>
        !fragment ||
        (hit.start <= fragment.start &&
          hit.end >= fragment.end &&
          (fragment.groupStart === undefined ||
            hit.start === fragment.groupStart)),
    ) ?? null
  );
}
