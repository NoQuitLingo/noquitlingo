const LATIN_CHARACTER_PATTERN = /\p{Script=Latin}/u;
const LETTER_CHARACTER_PATTERN = /\p{L}/u;
const LATIN_LOOKUP_ATOM_PATTERN = "[\\p{Script=Latin}\\p{M}\\p{N}]+";
const LATIN_LOOKUP_TOKEN_PATTERN = `${LATIN_LOOKUP_ATOM_PATTERN}(?:['’-]${LATIN_LOOKUP_ATOM_PATTERN})*`;
const LATIN_LOOKUP_RUN_REGEX = new RegExp(LATIN_LOOKUP_TOKEN_PATTERN, "gu");

export interface ReadingLookupRun {
  text: string;
  start: number;
  end: number;
  lookupText?: string;
}

export const normalizeReadingLookupText = (value: string): string =>
  String(value || "")
    .replace(/[’]/g, "'")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");

const containsNonLatinLetter = (value: string): boolean => {
  for (const codePoint of value) {
    if (
      LETTER_CHARACTER_PATTERN.test(codePoint) &&
      !LATIN_CHARACTER_PATTERN.test(codePoint)
    ) {
      return true;
    }
  }
  return false;
};

const isNormalizedReadingLookupEligible = (value: string): boolean =>
  LATIN_CHARACTER_PATTERN.test(value) && !containsNonLatinLetter(value);

export const isReadingLookupEligible = (value: string): boolean => {
  const normalized = normalizeReadingLookupText(value);
  return isNormalizedReadingLookupEligible(normalized);
};

const appendRun = (
  runs: ReadingLookupRun[],
  text: string,
  start: number,
  end: number,
  lookupText?: string,
) => {
  if (!text) return;
  const previous = runs[runs.length - 1];
  if (
    !lookupText &&
    previous &&
    !previous.lookupText &&
    previous.end === start
  ) {
    previous.text += text;
    previous.end = end;
    return;
  }
  runs.push({ text, start, end, ...(lookupText ? { lookupText } : {}) });
};

/**
 * Splits visible reading text into Latin lookup targets and inert text while
 * retaining UTF-16 offsets for DOM and React Native inline ranges.
 */
export const splitReadingLookupRuns = (text: string): ReadingLookupRun[] => {
  const runs: ReadingLookupRun[] = [];
  let cursor = 0;

  for (const match of text.matchAll(LATIN_LOOKUP_RUN_REGEX)) {
    const start = match.index;
    const candidate = match[0];
    const end = start + candidate.length;
    if (start > cursor) {
      appendRun(runs, text.slice(cursor, start), cursor, start);
    }

    const normalizedCandidate = normalizeReadingLookupText(candidate);
    const lookupText = isNormalizedReadingLookupEligible(normalizedCandidate)
      ? normalizedCandidate
      : undefined;
    appendRun(runs, candidate, start, end, lookupText);
    cursor = end;
  }

  if (cursor < text.length) {
    appendRun(runs, text.slice(cursor), cursor, text.length);
  }
  return runs;
};

/**
 * Keeps an eligible phrase target for its Latin/punctuation spacer spans. If
 * the preferred target contains another script, derives a target only when
 * the visible fragment contains exactly one Latin run.
 */
export const resolveReadingLookupText = (
  displayText: string,
  preferredLookupText?: string | null,
): string | undefined => {
  const preferred = normalizeReadingLookupText(preferredLookupText || "");
  const displayContainsNonLatinLetter = containsNonLatinLetter(displayText);
  if (
    preferred &&
    isNormalizedReadingLookupEligible(preferred) &&
    !displayContainsNonLatinLetter
  ) {
    return preferred;
  }
  if (displayContainsNonLatinLetter) {
    return undefined;
  }

  const lookupRuns = splitReadingLookupRuns(displayText).filter(
    (run): run is ReadingLookupRun & { lookupText: string } =>
      Boolean(run.lookupText),
  );
  return lookupRuns.length === 1 ? lookupRuns[0].lookupText : undefined;
};
