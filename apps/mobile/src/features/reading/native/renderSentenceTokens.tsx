import {
  matchWordbookPhrases,
  resolveReadingLookupText,
  type Collocation,
} from "@lumoralingo/shared";
import type { NativeSentenceTokenSpan } from "./types";

interface RenderSentenceTokensOptions {
  text: string;
  // Vocabulary sets are immutable snapshots: replace the set when membership changes.
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  wordbookPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  showHighlights?: boolean;
  collocations?: Collocation[];
  preserveWordBoundaries?: boolean;
}

interface RenderCollocation extends Collocation {
  isStudiedPhrase: boolean;
  isWordbookPhrase?: boolean;
}

const WORD_TOKEN_PATTERN = "[\\p{L}\\p{N}]+(?:['’-][\\p{L}\\p{N}]+)*";
const WORD_TOKEN_REGEX = new RegExp(`^${WORD_TOKEN_PATTERN}$`, "u");
const WORD_TOKEN_SCAN_REGEX = new RegExp(WORD_TOKEN_PATTERN, "gu");
const TOKEN_SPLIT_REGEX = new RegExp(`${WORD_TOKEN_PATTERN}|\\s+|[^\\s]`, "gu");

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
    .match(WORD_TOKEN_SCAN_REGEX);
  return matches || [];
};

const normalizeWordToken = (token: string): string =>
  canonicalizeApostrophes(token)
    .trim()
    .toLowerCase()
    .match(WORD_TOKEN_REGEX)?.[0] || "";

const normalizeLookupKeyWord = (text: string): string | undefined => {
  const normalized = normalizePhrase(text);
  return normalized || undefined;
};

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

const EMPTY_WORDS = new Set<string>();
// Share preprocessing across virtualized rows without retaining old account snapshots.
const knownWordsCache = new WeakMap<Set<string>, Set<string>>();
const normalizeKnownWords = (knownWords: Set<string>): Set<string> => {
  const cached = knownWordsCache.get(knownWords);
  if (cached) return cached;

  const set = new Set<string>();
  knownWords.forEach((entry) => {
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
  knownWordsCache.set(knownWords, set);
  return set;
};

interface StudyPhraseMeta {
  normalized: string;
  tokens: string[];
  isWordbookPhrase: boolean;
  order: number;
}
const studyPhraseCache = new WeakMap<
  Set<string>,
  Map<string, StudyPhraseMeta[]>
>();

const getStudyPhraseIndex = (phrases: Set<string>) => {
  const cached = studyPhraseCache.get(phrases);
  if (cached) return cached;
  const index = new Map<string, StudyPhraseMeta[]>();
  let order = 0;
  phrases.forEach((phrase) => {
    const tokens = tokenizePhrase(phrase);
    if (tokens.length < 2) return;
    const item: StudyPhraseMeta = {
      normalized: normalizePhrase(phrase),
      tokens,
      isWordbookPhrase: false,
      order: order++,
    };
    const bucket = index.get(tokens[0]);
    if (bucket) bucket.push(item);
    else index.set(tokens[0], [item]);
  });
  studyPhraseCache.set(phrases, index);
  return index;
};

const getStudyPhraseCandidates = (
  index: Map<string, StudyPhraseMeta[]>,
  words: string[],
): StudyPhraseMeta[] => {
  const candidates: StudyPhraseMeta[] = [];
  new Set(words).forEach((word) => {
    const bucket = index.get(word);
    if (bucket) candidates.push(...bucket);
  });
  // Preserve insertion-order tie breaking, independent of word order in the sentence.
  return candidates.sort((a, b) => a.order - b.order);
};

export const buildNativeSentenceTokenSpans = ({
  text,
  highlightSet = EMPTY_WORDS,
  studyWordSet = EMPTY_WORDS,
  studyPhraseSet = EMPTY_WORDS,
  wordbookPhraseSet = EMPTY_WORDS,
  knownWords = EMPTY_WORDS,
  showHighlights = true,
  collocations = [],
  preserveWordBoundaries = true,
}: RenderSentenceTokensOptions): NativeSentenceTokenSpan[] => {
  const sentenceText = text || "";
  if (!sentenceText) {
    return [];
  }

  const normalizedKnownSet = normalizeKnownWords(knownWords);
  const matchedWordbookPhrases = matchWordbookPhrases(
    sentenceText,
    wordbookPhraseSet,
  );
  const studyPhraseIndex = getStudyPhraseIndex(studyPhraseSet);

  const isStudiedCollocation = (collocationText: string): boolean => {
    if (!showHighlights || !studyPhraseIndex.size) return false;

    const normalized = normalizePhrase(collocationText);
    const tokens = tokenizePhrase(collocationText);
    if (!normalized || tokens.length < 2) return false;

    for (const studied of getStudyPhraseCandidates(studyPhraseIndex, tokens)) {
      if (studied.normalized === normalized) return true;
      if (areTokenArraysEqual(studied.tokens, tokens)) return true;
      if (isContiguousSubsequence(studied.tokens, tokens)) return true;
    }

    return false;
  };

  const tokens: string[] = sentenceText.match(TOKEN_SPLIT_REGEX) ?? [];
  const tokenStartOffsets: number[] = [];
  let offset = 0;
  tokens.forEach((token) => {
    tokenStartOffsets.push(offset);
    offset += token.length;
  });

  let wordCount = 0;
  const wordIndexMap: Record<number, number> = {};
  const wordTokens: string[] = [];
  tokens.forEach((token, tokenIndex) => {
    if (isWordToken(token)) {
      wordIndexMap[wordCount] = tokenIndex;
      wordTokens.push(normalizeWordToken(token));
      wordCount += 1;
    }
  });

  const studiedPhraseMeta = [
    ...getStudyPhraseCandidates(studyPhraseIndex, wordTokens),
    ...Array.from(matchedWordbookPhrases).map((phrase) => ({
      normalized: normalizePhrase(phrase),
      tokens: tokenizePhrase(phrase),
      isWordbookPhrase: true,
    })),
  ].filter((item) => item.tokens.length > 1);

  const standaloneStudyCollocations: RenderCollocation[] = [];
  const usedStudyPhraseWordIndices = new Set<number>();
  const resolveStudyPhraseKeyWord = (
    startWordIndex: number,
    endWordIndex: number,
    normalizedPhrase: string,
  ): string | undefined => {
    const matchedCollocation = (collocations || []).find((collocation) => {
      if (
        collocation.start_word_idx !== startWordIndex ||
        collocation.end_word_idx !== endWordIndex
      ) {
        return false;
      }
      return normalizePhrase(collocation.text) === normalizedPhrase;
    });
    return normalizeLookupKeyWord(matchedCollocation?.key_word || "");
  };

  if (showHighlights && studiedPhraseMeta.length) {
    const sortedStudyPhrases = [...studiedPhraseMeta].sort(
      (left, right) => right.tokens.length - left.tokens.length,
    );

    sortedStudyPhrases.forEach((studied) => {
      if (
        studied.tokens.length < 2 ||
        !studied.normalized ||
        normalizedKnownSet.has(studied.normalized)
      ) {
        return;
      }

      for (
        let startIndex = 0;
        startIndex <= wordTokens.length - studied.tokens.length;
        startIndex += 1
      ) {
        const endIndex = startIndex + studied.tokens.length - 1;
        let matched = true;
        for (
          let offsetIndex = 0;
          offsetIndex < studied.tokens.length;
          offsetIndex += 1
        ) {
          if (
            wordTokens[startIndex + offsetIndex] !== studied.tokens[offsetIndex]
          ) {
            matched = false;
            break;
          }
        }
        if (!matched) {
          continue;
        }

        let hasOverlap = false;
        for (let index = startIndex; index <= endIndex; index += 1) {
          if (usedStudyPhraseWordIndices.has(index)) {
            hasOverlap = true;
            break;
          }
        }
        if (hasOverlap) {
          continue;
        }

        for (let index = startIndex; index <= endIndex; index += 1) {
          usedStudyPhraseWordIndices.add(index);
        }
        standaloneStudyCollocations.push({
          text: studied.normalized,
          key_word: resolveStudyPhraseKeyWord(
            startIndex,
            endIndex,
            studied.normalized,
          ),
          start_word_idx: startIndex,
          end_word_idx: endIndex,
          isStudiedPhrase: true,
          isWordbookPhrase: studied.isWordbookPhrase,
        });
      }
    });
  }

  const usedIndices = new Set<number>();
  const filteredCollocations: RenderCollocation[] = [];
  const sorted = [
    ...standaloneStudyCollocations,
    ...(collocations || []).map((collocation) => ({
      ...collocation,
      isStudiedPhrase: isStudiedCollocation(collocation.text),
      isWordbookPhrase: false,
    })),
  ]
    .filter(
      (collocation) =>
        Number.isInteger(collocation.start_word_idx) &&
        Number.isInteger(collocation.end_word_idx) &&
        collocation.start_word_idx >= 0 &&
        collocation.end_word_idx >= collocation.start_word_idx &&
        collocation.end_word_idx < wordCount,
    )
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
    const charStart = tokenStartOffsets[plainTokenIndex] ?? 0;
    spans.push({
      key: /\S/.test(plainToken)
        ? `tok-${plainTokenIndex}`
        : `ws-${plainTokenIndex}`,
      text: plainToken,
      variant: "plain",
      isWord: false,
      tokenIndex: plainTokenIndex,
      charStart,
      charEnd: charStart + plainToken.length,
    });
  };

  while (tokenIndex < tokens.length) {
    const token = tokens[tokenIndex];

    if (!/\S/.test(token)) {
      const charStart = tokenStartOffsets[tokenIndex] ?? 0;
      spans.push({
        key: `ws-${tokenIndex}`,
        text: token,
        variant: "plain",
        isWord: false,
        tokenIndex,
        charStart,
        charEnd: charStart + token.length,
      });
      tokenIndex += 1;
      continue;
    }

    if (!isWordToken(token)) {
      const charStart = tokenStartOffsets[tokenIndex] ?? 0;
      spans.push({
        key: `tok-${tokenIndex}`,
        text: token,
        variant: "plain",
        isWord: false,
        tokenIndex,
        charStart,
        charEnd: charStart + token.length,
      });
      tokenIndex += 1;
      continue;
    }

    const collocation = wordToCollocation[wordIndex];
    const collocationTextRaw = (collocation?.text || "").toLowerCase().trim();
    const collocationLookupKey = collocationTextRaw.replace(/\s+/g, " ");
    const collocationKeyWord = normalizeLookupKeyWord(
      collocation?.key_word || "",
    );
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
      if (!preserveWordBoundaries) {
        const startTokenIndex = wordIndexMap[collocation.start_word_idx];
        const endWordTokenIndex = wordIndexMap[collocation.end_word_idx];
        const afterEndTokenIndex = endWordTokenIndex + 1;
        const charStart = tokenStartOffsets[startTokenIndex] ?? 0;
        const charEnd =
          (tokenStartOffsets[endWordTokenIndex] ?? charStart) +
          (tokens[endWordTokenIndex]?.length ?? 0);
        const isStudiedPhrase = showHighlights && collocation.isStudiedPhrase;

        const displayText = tokens
          .slice(startTokenIndex, afterEndTokenIndex)
          .join("");
        spans.push({
          key: `coll-${collocation.start_word_idx}-${collocation.end_word_idx}`,
          text: displayText,
          lookupText: resolveReadingLookupText(
            displayText,
            collocationLookupKey,
          ),
          keyWord: collocationKeyWord,
          variant: collocation.isWordbookPhrase
            ? "wordbook-phrase"
            : isStudiedPhrase
              ? "study-phrase"
              : "collocation",
          isWord: true,
          tokenIndex: startTokenIndex,
          wordIndex: collocation.start_word_idx,
          charStart,
          charEnd,
        });

        wordIndex = collocation.end_word_idx + 1;
        tokenIndex = afterEndTokenIndex;
        continue;
      }

      let nextTokenIndex = tokenIndex;
      const isStudiedPhrase = showHighlights && collocation.isStudiedPhrase;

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
          const charStart = tokenStartOffsets[innerTokenIndex] ?? 0;
          const displayText = tokens[innerTokenIndex];
          spans.push({
            key: `word-${innerTokenIndex}`,
            text: displayText,
            lookupText: resolveReadingLookupText(
              displayText,
              collocationLookupKey,
            ),
            keyWord: collocationKeyWord,
            variant: collocation.isWordbookPhrase
              ? "wordbook-phrase"
              : isStudiedPhrase
                ? "study-phrase"
                : "collocation",
            isWord: true,
            tokenIndex: innerTokenIndex,
            wordIndex: innerWordIndex,
            lookupGroupStart:
              tokenStartOffsets[wordIndexMap[collocation.start_word_idx]],
            charStart,
            charEnd: charStart + tokens[innerTokenIndex].length,
            continuesFromPrevious: innerWordIndex > collocation.start_word_idx,
            continuesToNext: innerWordIndex < collocation.end_word_idx,
          });

          for (
            let spacerTokenIndex = innerTokenIndex + 1;
            typeof followingWordTokenIndex === "number" &&
            spacerTokenIndex < followingWordTokenIndex;
            spacerTokenIndex += 1
          ) {
            const spacerCharStart = tokenStartOffsets[spacerTokenIndex] ?? 0;
            const displayText = tokens[spacerTokenIndex];
            spans.push({
              key: `ws-${spacerTokenIndex}`,
              text: displayText,
              lookupText: resolveReadingLookupText(
                displayText,
                collocationLookupKey,
              ),
              keyWord: collocationKeyWord,
              variant: collocation.isWordbookPhrase
                ? "wordbook-phrase"
                : isStudiedPhrase
                  ? "study-phrase"
                  : "collocation",
              isWord: false,
              tokenIndex: spacerTokenIndex,
              lookupGroupStart:
                tokenStartOffsets[wordIndexMap[collocation.start_word_idx]],
              charStart: spacerCharStart,
              charEnd: spacerCharStart + tokens[spacerTokenIndex].length,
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
        const charStart = tokenStartOffsets[innerTokenIndex] ?? 0;
        const endTokenIndex = Math.max(innerTokenIndex, spanEndTokenIndex - 1);
        const charEnd =
          (tokenStartOffsets[endTokenIndex] ?? charStart) +
          (tokens[endTokenIndex]?.length ?? 0);

        const displayText = tokens
          .slice(innerTokenIndex, spanEndTokenIndex)
          .join("");
        spans.push({
          key: `coll-${collocation.start_word_idx}-${innerTokenIndex}`,
          text: displayText,
          lookupText: resolveReadingLookupText(
            displayText,
            collocationLookupKey,
          ),
          keyWord: collocationKeyWord,
          variant: collocation.isWordbookPhrase
            ? "wordbook-phrase"
            : isStudiedPhrase
              ? "study-phrase"
              : "collocation",
          isWord: true,
          tokenIndex: innerTokenIndex,
          wordIndex: innerWordIndex,
          charStart,
          charEnd,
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

    const charStart = tokenStartOffsets[tokenIndex] ?? 0;
    spans.push({
      key: `word-${tokenIndex}`,
      text: token,
      lookupText: resolveReadingLookupText(token, normalizedWord),
      isWord: true,
      tokenIndex,
      wordIndex,
      charStart,
      charEnd: charStart + token.length,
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
