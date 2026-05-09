import type { Collocation } from "@lumoralingo/shared";
import type { NativeSentenceTokenSpan } from "./types";

interface RenderSentenceTokensOptions {
  text: string;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  showHighlights?: boolean;
  collocations?: Collocation[];
  preserveWordBoundaries?: boolean;
}

interface RenderCollocation extends Collocation {
  isStudiedPhrase: boolean;
}

const WORD_TOKEN_PATTERN = "[\\p{L}\\p{N}]+(?:['’-][\\p{L}\\p{N}]+)*";
const WORD_TOKEN_REGEX = new RegExp(`^${WORD_TOKEN_PATTERN}$`, "u");
const TOKEN_SPLIT_REGEX = new RegExp(`${WORD_TOKEN_PATTERN}|\\s+|[^\\s]`, "gu");
const MAX_JOINED_STUDY_PHRASE_WORDS = 3;

const canonicalizeApostrophes = (text: string): string =>
  text.replace(/[’]/g, "'");

const normalizePhrase = (text: string): string =>
  canonicalizeApostrophes(text)
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "");

const tokenizePhrase = (text: string): string[] => {
  const matches = canonicalizeApostrophes(text)
    .toLowerCase()
    .match(new RegExp(WORD_TOKEN_PATTERN, "gu"));
  return matches || [];
};

const normalizeWordToken = (token: string): string =>
  canonicalizeApostrophes(token)
    .trim()
    .toLowerCase()
    .match(WORD_TOKEN_REGEX)?.[0] || "";

const isWordToken = (token: string): boolean =>
  WORD_TOKEN_REGEX.test(canonicalizeApostrophes(token));

const areTokenArraysEqual = (a: string[], b: string[]): boolean => {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
};

const isContiguousSubsequence = (small: string[], large: string[]): boolean => {
  if (!small.length || small.length > large.length) return false;

  for (let index = 0; index <= large.length - small.length; index += 1) {
    let matched = true;
    for (let inner = 0; inner < small.length; inner += 1) {
      if (large[index + inner] !== small[inner]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }

  return false;
};

const normalizeKnownWords = (knownWords?: Set<string>): Set<string> => {
  const set = new Set<string>();
  (knownWords || new Set<string>()).forEach((entry) => {
    const raw = String(entry || "")
      .replace(/[’]/g, "'")
      .toLowerCase()
      .trim();
    if (!raw) return;

    set.add(raw.replace(/\s+/g, " "));

    const phrase = normalizePhrase(raw);
    if (phrase) {
      set.add(phrase);
    }

    const word = normalizeWordToken(raw);
    if (word) {
      set.add(word);
    }
  });
  return set;
};

export const buildNativeSentenceTokenSpans = ({
  text,
  highlightSet = new Set<string>(),
  studyWordSet = new Set<string>(),
  studyPhraseSet = new Set<string>(),
  knownWords = new Set<string>(),
  showHighlights = true,
  collocations = [],
  preserveWordBoundaries = false,
}: RenderSentenceTokensOptions): NativeSentenceTokenSpan[] => {
  const sentenceText = text || "";
  if (!sentenceText) {
    return [];
  }

  const normalizedKnownSet = normalizeKnownWords(knownWords);
  const studiedPhraseMeta = Array.from(studyPhraseSet)
    .map((phrase) => ({
      normalized: normalizePhrase(phrase),
      tokens: tokenizePhrase(phrase),
    }))
    .filter((item) => item.tokens.length > 1);

  const isStudiedCollocation = (collocationText: string): boolean => {
    if (!showHighlights || !studiedPhraseMeta.length) return false;

    const normalized = normalizePhrase(collocationText);
    const tokens = tokenizePhrase(collocationText);
    if (!normalized || tokens.length < 2) return false;

    for (const studied of studiedPhraseMeta) {
      if (studied.normalized === normalized) return true;
      if (areTokenArraysEqual(studied.tokens, tokens)) return true;
      if (isContiguousSubsequence(tokens, studied.tokens)) return true;
      if (isContiguousSubsequence(studied.tokens, tokens)) return true;
    }

    return false;
  };

  const tokens = sentenceText.match(TOKEN_SPLIT_REGEX) || [];

  let wordCount = 0;
  const wordIndexMap: Record<number, number> = {};
  tokens.forEach((token, tokenIndex) => {
    if (isWordToken(token)) {
      wordIndexMap[wordCount] = tokenIndex;
      wordCount += 1;
    }
  });

  const usedIndices = new Set<number>();
  const filteredCollocations: RenderCollocation[] = [];
  const sorted = (collocations || [])
    .map((collocation) => ({
      ...collocation,
      isStudiedPhrase: isStudiedCollocation(collocation.text),
    }))
    .sort((a, b) => {
      if (a.isStudiedPhrase !== b.isStudiedPhrase) {
        return a.isStudiedPhrase ? -1 : 1;
      }

      const aLength = a.end_word_idx - a.start_word_idx;
      const bLength = b.end_word_idx - b.start_word_idx;
      if (aLength !== bLength) return bLength - aLength;

      const aConfidence = a.confidence ?? 0;
      const bConfidence = b.confidence ?? 0;
      if (aConfidence !== bConfidence) return bConfidence - aConfidence;

      return a.start_word_idx - b.start_word_idx;
    });

  for (const collocation of sorted) {
    let hasOverlap = false;
    for (
      let wordIndex = collocation.start_word_idx;
      wordIndex <= collocation.end_word_idx;
      wordIndex += 1
    ) {
      if (usedIndices.has(wordIndex)) {
        hasOverlap = true;
        break;
      }
    }

    if (!hasOverlap) {
      filteredCollocations.push(collocation);
      for (
        let wordIndex = collocation.start_word_idx;
        wordIndex <= collocation.end_word_idx;
        wordIndex += 1
      ) {
        usedIndices.add(wordIndex);
      }
    }
  }

  const wordToCollocation: Record<number, RenderCollocation> = {};
  filteredCollocations.forEach((collocation) => {
    for (
      let wordIndex = collocation.start_word_idx;
      wordIndex <= collocation.end_word_idx;
      wordIndex += 1
    ) {
      wordToCollocation[wordIndex] = collocation;
    }
  });

  const spans: NativeSentenceTokenSpan[] = [];
  let wordIndex = 0;
  let tokenIndex = 0;

  const appendPlainToken = (plainTokenIndex: number) => {
    const plainToken = tokens[plainTokenIndex];
    spans.push({
      key: /\S/.test(plainToken)
        ? `tok-${plainTokenIndex}`
        : `ws-${plainTokenIndex}`,
      text: plainToken,
      variant: "plain",
    });
  };

  while (tokenIndex < tokens.length) {
    const token = tokens[tokenIndex];

    if (!/\S/.test(token)) {
      spans.push({
        key: `ws-${tokenIndex}`,
        text: token,
        variant: "plain",
      });
      tokenIndex += 1;
      continue;
    }

    if (!isWordToken(token)) {
      spans.push({
        key: `tok-${tokenIndex}`,
        text: token,
        variant: "plain",
      });
      tokenIndex += 1;
      continue;
    }

    const collocation = wordToCollocation[wordIndex];
    const collocationTextRaw = (collocation?.text || "").toLowerCase().trim();
    const collocationLookupKey = collocationTextRaw.replace(/\s+/g, " ");
    const isKnownCollocation =
      !!collocation &&
      (normalizedKnownSet.has(collocationLookupKey) ||
        normalizedKnownSet.has(normalizePhrase(collocationTextRaw)));

    const suppressCollocationForStudyWord =
      !!collocation &&
      showHighlights &&
      !collocation.isStudiedPhrase &&
      (() => {
        for (
          let innerWordIndex = collocation.start_word_idx;
          innerWordIndex <= collocation.end_word_idx;
          innerWordIndex += 1
        ) {
          const innerTokenIndex = wordIndexMap[innerWordIndex];
          if (innerTokenIndex === undefined) continue;
          const normalizedWord = normalizeWordToken(tokens[innerTokenIndex]);
          if (normalizedWord && studyWordSet.has(normalizedWord)) {
            return true;
          }
        }
        return false;
      })();

    if (
      collocation &&
      wordIndex === collocation.start_word_idx &&
      !suppressCollocationForStudyWord &&
      !isKnownCollocation
    ) {
      let nextTokenIndex = tokenIndex;
      const isStudiedPhrase = showHighlights && collocation.isStudiedPhrase;
      const studiedPhraseWordCount =
        collocation.end_word_idx - collocation.start_word_idx + 1;
      const canJoinStudiedPhrase =
        studiedPhraseWordCount <= MAX_JOINED_STUDY_PHRASE_WORDS;

      if (preserveWordBoundaries && isStudiedPhrase && canJoinStudiedPhrase) {
        const startTokenIndex = wordIndexMap[collocation.start_word_idx];
        const endTokenIndex = wordIndexMap[collocation.end_word_idx];

        if (
          typeof startTokenIndex === "number" &&
          typeof endTokenIndex === "number" &&
          startTokenIndex <= endTokenIndex
        ) {
          spans.push({
            key: `study-phrase-${collocation.start_word_idx}-${startTokenIndex}`,
            text: tokens.slice(startTokenIndex, endTokenIndex + 1).join(""),
            lookupText: collocationLookupKey,
            variant: "study-phrase",
          });

          wordIndex = collocation.end_word_idx + 1;
          tokenIndex = endTokenIndex + 1;
          continue;
        }
      }

      for (
        let innerWordIndex = collocation.start_word_idx;
        innerWordIndex <= collocation.end_word_idx;
        innerWordIndex += 1
      ) {
        const innerTokenIndex = wordIndexMap[innerWordIndex];
        const followingWordTokenIndex =
          innerWordIndex < collocation.end_word_idx
            ? wordIndexMap[innerWordIndex + 1]
            : undefined;

        while (nextTokenIndex < innerTokenIndex) {
          appendPlainToken(nextTokenIndex);
          nextTokenIndex += 1;
        }

        if (preserveWordBoundaries) {
          spans.push({
            key: `word-${innerTokenIndex}`,
            text: tokens[innerTokenIndex],
            lookupText: collocationLookupKey,
            variant: isStudiedPhrase ? "study-phrase" : "collocation",
            continuesFromPrevious: innerWordIndex > collocation.start_word_idx,
            continuesToNext: innerWordIndex < collocation.end_word_idx,
          });

          for (
            let spacerTokenIndex = innerTokenIndex + 1;
            typeof followingWordTokenIndex === "number" &&
            spacerTokenIndex < followingWordTokenIndex;
            spacerTokenIndex += 1
          ) {
            spans.push({
              key: `coll-space-${collocation.start_word_idx}-${spacerTokenIndex}`,
              text: tokens[spacerTokenIndex],
              lookupText: collocationLookupKey,
              variant: isStudiedPhrase ? "study-phrase" : "collocation",
              continuesFromPrevious: true,
              continuesToNext: true,
            });
          }

          nextTokenIndex =
            typeof followingWordTokenIndex === "number"
              ? followingWordTokenIndex
              : innerTokenIndex + 1;
          continue;
        }

        const spanEndTokenIndex =
          typeof followingWordTokenIndex === "number"
            ? followingWordTokenIndex
            : innerTokenIndex + 1;

        spans.push({
          key: `coll-${collocation.start_word_idx}-${innerTokenIndex}`,
          text: tokens.slice(innerTokenIndex, spanEndTokenIndex).join(""),
          lookupText: collocationLookupKey,
          variant: isStudiedPhrase ? "study-phrase" : "collocation",
          continuesFromPrevious: innerWordIndex > collocation.start_word_idx,
          continuesToNext: innerWordIndex < collocation.end_word_idx,
        });

        nextTokenIndex = spanEndTokenIndex;
      }

      wordIndex = collocation.end_word_idx + 1;
      tokenIndex = nextTokenIndex;
      continue;
    }

    if (
      collocation &&
      !suppressCollocationForStudyWord &&
      !isKnownCollocation
    ) {
      wordIndex += 1;
      tokenIndex += 1;
      continue;
    }

    const normalizedWord = normalizeWordToken(token);
    const isKnown = normalizedKnownSet.has(normalizedWord);
    const isVocabHighlighted =
      !isKnown && showHighlights && highlightSet.has(normalizedWord);
    const isStudyWordHighlighted =
      !isKnown && showHighlights && studyWordSet.has(normalizedWord);

    spans.push({
      key: `word-${tokenIndex}`,
      text: token,
      lookupText: normalizedWord,
      variant: isStudyWordHighlighted
        ? "study-word"
        : isVocabHighlighted
          ? "vocab"
          : "word",
    });

    wordIndex += 1;
    tokenIndex += 1;
  }

  return spans;
};
