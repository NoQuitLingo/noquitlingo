import { createContext } from "react";
import {
  canonicalizeText,
  DEFAULT_LEARNING_LANGUAGE,
  resolveSelection,
  tokenize,
  visibleMatches,
  type LearningLanguage,
  type Match,
  type SourceRange,
  type TextOrigin,
} from "@noquitlingo/language-core";
import type { Collocation } from "../hooks/useCollocationLoader";
import { normalizePhrase } from "./collocationHighlight";
import { isReadingLookupEligible } from "./readingLookup";
import { matchWordbookPhraseRanges } from "./wordbookMatcher";

/** Absence keeps compatibility for standalone English surfaces. An explicit
 * unsupported material decision is never an invitation to use the default. */
export const ReadingTextContext = createContext<
  | {
      learningLanguage: LearningLanguage | null;
      revision?: string;
    }
  | undefined
>(undefined);

export interface ReadingSentenceOptions extends Omit<
  TextOrigin,
  "learningLanguage"
> {
  learningLanguage?: LearningLanguage | null;
  text: string;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  wordbookPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  showHighlights?: boolean;
  collocations?: Collocation[];
  preserveWordBoundaries?: boolean;
}

export interface ReadingSentenceSpan extends SourceRange {
  tokenIndex: number;
  wordIndex?: number;
  variant:
    | "plain"
    | "word"
    | "vocab"
    | "study-word"
    | "study-phrase"
    | "wordbook-phrase"
    | "collocation";
  lookupText?: string;
  keyWord?: string;
  detected?: boolean;
  lookupGroupStart?: number;
  continuesFromPrevious?: boolean;
  continuesToNext?: boolean;
}

interface Word extends Match {
  wordIndex: number;
  inert: boolean;
}

interface Phrase extends Match {
  first: number;
  last: number;
  variant: "study-phrase" | "wordbook-phrase" | "collocation";
  detected?: Collocation;
  order: number;
}

// These are presentation breaks *only in gaps left by the processor*. Retain
// opaque text hosts and their legacy collocation ordinals, never a lookup key
// derived from just the supported prefix of a mixed-script host.
const gapParts = /\s+|[\p{L}\p{M}]+|\S/gu;
const letter = /\p{L}/u;
function sourceParts(text: string, options: TextOrigin) {
  const parts: (Word | SourceRange)[] = [];
  const words: Word[] = [];
  const addWord = (range: SourceRange, key: string, inert: boolean) => {
    const previous = words[words.length - 1];
    if (previous && previous.end === range.start && (previous.inert || inert)) {
      previous.text += range.text;
      previous.end = range.end;
      previous.canonicalText = canonicalizeText(
        previous.text,
        options.learningLanguage,
      );
      previous.inert = true;
      return;
    }
    const word: Word = {
      ...range,
      canonicalText: key,
      itemType: "word",
      wordIndex: words.length,
      inert,
    };
    words.push(word);
    parts.push(word);
  };
  let cursor = 0;
  const gap = (end: number) => {
    if (end === cursor) return;
    for (const match of text.slice(cursor, end).matchAll(gapParts)) {
      const start = cursor + match.index;
      const range = resolveSelection(
        text,
        start,
        start + match[0].length,
        options,
      )!;
      if (letter.test(range.text))
        addWord(
          range,
          canonicalizeText(range.text, options.learningLanguage),
          true,
        );
      else parts.push(range);
    }
  };
  for (const token of tokenize(text, options)) {
    gap(token.start);
    addWord(token, token.canonicalText, false);
    cursor = token.end;
  }
  gap(text.length);
  return { parts, words };
}

// Immutable snapshots outlive individual virtualized rows. A reused set under
// another processor must not inherit the previous processor's comparison keys.
const empty = new Set<string>();
function snapshotCache<T>(
  prepare: (entries: Set<string>, language: LearningLanguage) => T,
) {
  const snapshots = new WeakMap<Set<string>, Map<LearningLanguage, T>>();
  return (entries: Set<string>, language: LearningLanguage) => {
    let byLanguage = snapshots.get(entries);
    if (!byLanguage) {
      byLanguage = new Map();
      snapshots.set(entries, byLanguage);
    }
    let value = byLanguage.get(language);
    if (value === undefined) {
      value = prepare(entries, language);
      byLanguage.set(language, value);
    }
    return value;
  };
}

const comparisonKeys = snapshotCache((entries, language) => {
  const keys = new Set<string>();
  entries.forEach((entry) => {
    keys.add(canonicalizeText(entry, language));
    keys.add(normalizePhrase(entry, language));
  });
  return keys;
});

const studyIndex = snapshotCache((entries, learningLanguage) => {
  const index = new Map<
    string,
    { key: string; count: number; order: number }[]
  >();
  let order = 0;
  for (const entry of entries) {
    const { words } = sourceParts(entry, { learningLanguage });
    if (words.length < 2) continue;
    const first = words[0].canonicalText;
    const bucket = index.get(first) ?? [];
    bucket.push({
      key: normalizePhrase(entry, learningLanguage),
      count: words.length,
      order: order++,
    });
    index.set(first, bucket);
  }
  return index;
});

function sentencePhrases(
  {
    text,
    studyPhraseSet = empty,
    wordbookPhraseSet = empty,
    showHighlights = true,
    collocations = [],
  }: ReadingSentenceOptions,
  options: TextOrigin,
  words: Word[],
  known: Set<string>,
  studied: Set<string>,
): Phrase[] {
  const language = options.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE;
  const candidates: Phrase[] = [];
  const add = (
    first: number,
    last: number,
    key: string,
    variant: Phrase["variant"],
    order: number,
    detected?: Collocation,
  ) => {
    if (known.has(key) || last <= first || !words[first] || !words[last])
      return;
    const start = words[first].start;
    const end = words[last].end;
    const range = resolveSelection(text, start, end, options)!;
    // A stale ordinal must never paint (or remove) unrelated source text.
    if (canonicalizeText(range.text, language) !== key) return;
    candidates.push({
      ...range,
      itemType: "phrase",
      canonicalText: key,
      first,
      last,
      variant,
      order,
      detected,
    });
  };
  if (showHighlights) {
    const index = studyIndex(studyPhraseSet, language);
    words.forEach((word, first) => {
      for (const entry of index.get(word.canonicalText) ?? []) {
        add(
          first,
          first + entry.count - 1,
          entry.key,
          "study-phrase",
          entry.order,
        );
      }
    });
    if (wordbookPhraseSet.size) {
      const starts = new Map(words.map((word) => [word.start, word.wordIndex]));
      const ends = new Map(words.map((word) => [word.end, word.wordIndex]));
      for (const hit of matchWordbookPhraseRanges(
        text,
        wordbookPhraseSet,
        options,
      )) {
        const first = starts.get(hit.start);
        const last = ends.get(hit.end);
        if (first !== undefined && last !== undefined)
          add(
            first,
            last,
            hit.canonicalText,
            "wordbook-phrase",
            studyPhraseSet.size,
          );
      }
    }
  }
  const standalone = candidates.slice();
  for (const collocation of collocations) {
    const { start_word_idx: first, end_word_idx: last } = collocation;
    if (
      !Number.isInteger(first) ||
      !Number.isInteger(last) ||
      first < 0 ||
      last >= words.length ||
      first >= last
    )
      continue;
    const contained = standalone.find(
      (hit) =>
        hit.variant === "study-phrase" &&
        hit.first >= first &&
        hit.last <= last,
    );
    if (
      !contained &&
      showHighlights &&
      words
        .slice(first, last + 1)
        .some((word) => studied.has(word.canonicalText))
    )
      continue;
    add(
      first,
      last,
      canonicalizeText(collocation.text, language),
      contained ? "study-phrase" : "collocation",
      contained?.order ?? 0,
      collocation,
    );
  }
  // Preserve the native longest-first, then snapshot-order tie break. A
  // detected expansion of a studied phrase retains its headword and styling.
  candidates.sort(
    (a, b) =>
      Number(a.variant === "collocation") -
        Number(b.variant === "collocation") ||
      b.last - b.first - (a.last - a.first) ||
      a.order - b.order ||
      Number(Boolean(b.detected)) - Number(Boolean(a.detected)) ||
      (b.detected?.confidence ?? 0) - (a.detected?.confidence ?? 0) ||
      a.start - b.start,
  );
  const used = new Set<number>();
  return candidates.filter((hit) => {
    for (let i = hit.first; i <= hit.last; i++) if (used.has(i)) return false;
    for (let i = hit.first; i <= hit.last; i++) used.add(i);
    return true;
  });
}

export function isReadingStudyEmphasized(
  value: string,
  variant: ReadingSentenceSpan["variant"],
  words?: Set<string>,
  phrases?: Set<string>,
  learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
) {
  if (variant === "study-word" && words)
    return comparisonKeys(words, learningLanguage).has(
      canonicalizeText(value, learningLanguage),
    );
  return (
    variant === "study-phrase" &&
    !!phrases &&
    matchWordbookPhraseRanges(value, phrases, { learningLanguage }).length > 0
  );
}

/** Shared display policy. Web can draw one rich phrase host; native keeps
 * stable individual hosts, including punctuation and spaces within a phrase. */
export function buildReadingSentenceSpans(
  input: ReadingSentenceOptions,
): ReadingSentenceSpan[] {
  const {
    text,
    origin,
    revision,
    learningLanguage = DEFAULT_LEARNING_LANGUAGE,
    showHighlights = true,
    knownWords = empty,
    studyWordSet = empty,
    highlightSet = empty,
    preserveWordBoundaries = true,
  } = input;
  if (!text) return [];
  if (learningLanguage === null)
    return Array.from(text.matchAll(/\s+|\S+/gu), (match, tokenIndex) => ({
      ...resolveSelection(text, match.index, match.index + match[0].length, {
        origin,
        revision,
      })!,
      tokenIndex,
      variant: "plain" as const,
    }));
  const options = { origin, revision, learningLanguage };
  const { parts, words } = sourceParts(text, options);
  const known = comparisonKeys(knownWords, learningLanguage);
  const studied = comparisonKeys(studyWordSet, learningLanguage);
  const vocab = comparisonKeys(highlightSet, learningLanguage);
  const phrases = sentencePhrases(input, options, words, known, studied);
  const visible = visibleMatches(
    [...phrases, ...words].sort((a, b) => a.start - b.start || b.end - a.end),
  );
  const spans: ReadingSentenceSpan[] = [];
  let next = 0;
  let phrase: Phrase | undefined;
  let phraseLookup: string | undefined;
  for (let tokenIndex = 0; tokenIndex < parts.length; tokenIndex++) {
    const part = parts[tokenIndex];
    if (phrase && phrase.end <= part.start) phrase = undefined;
    const hit = visible[next];
    if (hit && hit.start === part.start) {
      next++;
      if (hit.itemType === "phrase") {
        phrase = hit as Phrase;
        phraseLookup = isReadingLookupEligible(phrase.text, learningLanguage)
          ? phrase.canonicalText
          : undefined;
      }
    }
    const word = "wordIndex" in part ? part : undefined;
    const lookupText =
      word && !word.inert && letter.test(word.text)
        ? word.canonicalText
        : undefined;
    if (phrase) {
      if (!preserveWordBoundaries && part.start !== phrase.start) continue;
      const range = preserveWordBoundaries ? part : phrase;
      spans.push({
        ...range,
        tokenIndex,
        wordIndex: word?.wordIndex,
        variant: phrase.variant,
        lookupText:
          phraseLookup ?? (preserveWordBoundaries ? lookupText : undefined),
        keyWord: phrase.detected?.key_word,
        detected: !!phrase.detected,
        lookupGroupStart: phraseLookup ? phrase.start : undefined,
        continuesFromPrevious: range.start > phrase.start,
        continuesToNext: range.end < phrase.end,
      });
    } else if (word) {
      const highlight = showHighlights && !known.has(word.canonicalText);
      spans.push({
        ...word,
        tokenIndex,
        lookupText,
        variant:
          highlight && studied.has(word.canonicalText)
            ? "study-word"
            : highlight && vocab.has(word.canonicalText)
              ? "vocab"
              : "word",
      });
    } else spans.push({ ...part, tokenIndex, variant: "plain" });
  }
  return spans;
}
