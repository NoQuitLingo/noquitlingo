import React, { memo, useCallback, useContext, useMemo } from "react";
import { ReadingWordWiseContext } from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { ReadingWordWiseTips } from "../../reading/ReadingWordWiseTips";
import {
  isReadingLookupEligible,
  matchWordbookPhrases,
  normalizeReadingLookupText,
  splitReadingLookupRuns,
} from "@lumoralingo/shared";
import type { SentenceBlockProps, Collocation } from "../types";
import { renderInlineTextRange } from "./richText";

interface RenderCollocation extends Collocation {
  isStudiedPhrase: boolean;
}

interface RenderStudyPhrase {
  normalized: string;
  start_word_idx: number;
  end_word_idx: number;
  isWordbook: boolean;
}

const WORD_TOKEN_PATTERN = "[\\p{L}\\p{N}]+(?:['’-][\\p{L}\\p{N}]+)*";
const WORD_TOKEN_REGEX = new RegExp(`^${WORD_TOKEN_PATTERN}$`, "u");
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
    .match(new RegExp(WORD_TOKEN_PATTERN, "gu"));
  return matches || [];
};

const areTokenArraysEqual = (a: string[], b: string[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const normalizeWordToken = (token: string): string =>
  canonicalizeApostrophes(token)
    .trim()
    .toLowerCase()
    .match(WORD_TOKEN_REGEX)?.[0] || "";

const isWordToken = (token: string): boolean =>
  WORD_TOKEN_REGEX.test(canonicalizeApostrophes(token));

const isContiguousSubsequence = (small: string[], large: string[]): boolean => {
  if (!small.length || small.length > large.length) return false;
  for (let i = 0; i <= large.length - small.length; i++) {
    let matched = true;
    for (let j = 0; j < small.length; j++) {
      if (large[i + j] !== small[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
};

/**
 * 句子渲染组件
 *
 * 功能：
 * - 词汇高亮 (COCA/CET)
 * - 学习高亮 (查过的词 - amber underline, 查过的短语 - amber background)
 * - 搭配词组渲染
 * - 不清楚句子标记
 *
 * 性能优化：
 * - 使用 memo 避免不必要的重渲染
 * - 自定义 arePropsEqual 处理 Set 比较
 */

// 不清楚句子样式
const getUnclearSentenceClass = (unclearChoice?: string): string => {
  switch (unclearChoice) {
    case "vocabulary":
      return "border-s-4 border-category-reading-border bg-category-reading-bg/5 ps-2 -ms-2";
    case "grammar":
      return "border-s-4 border-category-sentenceStudy-border bg-category-sentenceStudy-bg/5 ps-2 -ms-2";
    case "both":
      return "border-s-4 border-category-podcast-border bg-category-podcast-bg/5 ps-2 -ms-2";
    default:
      return "";
  }
};

// Set 比较函数
const areSetsEqual = (setA?: Set<string>, setB?: Set<string>): boolean => {
  if (setA === setB) return true;
  if (!setA || !setB) return false;
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
};

// Props 比较函数
const arePropsEqual = (
  prev: SentenceBlockProps,
  next: SentenceBlockProps,
): boolean => {
  if (prev.text !== next.text) return false;
  if (
    prev.sentenceIndex !== next.sentenceIndex ||
    prev.reviewSelectable !== next.reviewSelectable ||
    prev.reviewSelected !== next.reviewSelected
  )
    return false;
  if (prev.showHighlights !== next.showHighlights) return false;
  if (!areSetsEqual(prev.highlightSet, next.highlightSet)) return false;
  if (!areSetsEqual(prev.studyWordSet, next.studyWordSet)) return false;
  if (!areSetsEqual(prev.studyPhraseSet, next.studyPhraseSet)) return false;
  if (!areSetsEqual(prev.emphasizedStudyWordSet, next.emphasizedStudyWordSet))
    return false;
  if (
    !areSetsEqual(prev.emphasizedStudyPhraseSet, next.emphasizedStudyPhraseSet)
  )
    return false;
  if (!areSetsEqual(prev.wordbookPhraseSet, next.wordbookPhraseSet))
    return false;
  if (!areSetsEqual(prev.knownWords, next.knownWords)) return false;
  if (prev.collocations !== next.collocations) return false;
  if (prev.unclearInfo !== next.unclearInfo) return false;
  if (prev.interactiveWords !== next.interactiveWords) return false;
  if (prev.interactiveLookupScope !== next.interactiveLookupScope) return false;
  if (prev.compactSpacing !== next.compactSpacing) return false;
  if (prev.inline !== next.inline) return false;
  if (prev.inlineSpans !== next.inlineSpans) return false;
  return true;
};

export const SentenceBlock = memo(function SentenceBlock({
  text,
  sentenceIndex,
  reviewSelectable = false,
  reviewSelected = false,
  highlightSet,
  studyWordSet = new Set(),
  studyPhraseSet = new Set(),
  emphasizedStudyWordSet = new Set(),
  emphasizedStudyPhraseSet = new Set(),
  wordbookPhraseSet = new Set(),
  knownWords = new Set(),
  showHighlights = true,
  collocations = [],
  unclearInfo,
  interactiveWords = true,
  interactiveLookupScope = "all",
  compactSpacing = false,
  inline = false,
  inlineSpans,
}: SentenceBlockProps) {
  const { t } = useI18n();
  const sentenceText = text || "";
  const wordWise = useContext(ReadingWordWiseContext);

  const normalizedKnownSet = useMemo(() => {
    const set = new Set<string>();
    (knownWords || new Set<string>()).forEach((entry) => {
      const raw = String(entry || "")
        .replace(/[’]/g, "'")
        .toLowerCase()
        .trim();
      if (!raw) return;
      set.add(raw.replace(/\s+/g, " "));

      const phraseNormalized = normalizePhrase(raw);
      if (phraseNormalized) {
        set.add(phraseNormalized);
      }

      const wordNormalized = normalizeWordToken(raw);
      if (wordNormalized) {
        set.add(wordNormalized);
      }
    });
    return set;
  }, [knownWords]);

  const normalizedEmphasizedStudyWordSet = useMemo(
    () =>
      new Set(
        Array.from(emphasizedStudyWordSet)
          .map((word) => normalizeWordToken(word))
          .filter(Boolean),
      ),
    [emphasizedStudyWordSet],
  );

  const emphasizedStudyPhraseMeta = useMemo(
    () =>
      Array.from(emphasizedStudyPhraseSet)
        .map((phrase) => ({
          normalized: normalizePhrase(phrase),
          tokens: tokenizePhrase(phrase),
        }))
        .filter((phrase) => phrase.normalized && phrase.tokens.length > 1),
    [emphasizedStudyPhraseSet],
  );

  const isEmphasizedStudyPhrase = useCallback(
    (phraseText: string): boolean => {
      const normalized = normalizePhrase(phraseText);
      const tokens = tokenizePhrase(phraseText);
      if (!normalized || tokens.length < 2) return false;

      return emphasizedStudyPhraseMeta.some(
        (target) =>
          target.normalized === normalized ||
          isContiguousSubsequence(target.tokens, tokens),
      );
    },
    [emphasizedStudyPhraseMeta],
  );

  const studiedPhraseMeta = useMemo(() => {
    const matchedWordbookPhrases = matchWordbookPhrases(
      sentenceText,
      wordbookPhraseSet,
    );
    return [
      ...Array.from(studyPhraseSet || []).map((phrase) => ({
        phrase,
        isWordbook: false,
      })),
      ...Array.from(matchedWordbookPhrases).map((phrase) => ({
        phrase,
        isWordbook: true,
      })),
    ]
      .map(({ phrase, isWordbook }) => ({
        normalized: normalizePhrase(phrase),
        tokens: tokenizePhrase(phrase),
        isWordbook,
      }))
      .filter((item) => item.tokens.length > 1);
  }, [sentenceText, studyPhraseSet, wordbookPhraseSet]);

  const isStudiedCollocation = useCallback(
    (collocationText: string): boolean => {
      if (!showHighlights || !studiedPhraseMeta.length) return false;

      const normalized = normalizePhrase(collocationText);
      const tokens = tokenizePhrase(collocationText);
      if (!normalized || tokens.length < 2) return false;

      for (const studied of studiedPhraseMeta) {
        if (studied.isWordbook) continue;
        if (studied.normalized === normalized) return true;
        if (areTokenArraysEqual(studied.tokens, tokens)) return true;
        if (isContiguousSubsequence(studied.tokens, tokens)) return true;
      }

      return false;
    },
    [showHighlights, studiedPhraseMeta],
  );

  // 解析 tokens
  const tokens = useMemo(
    () => sentenceText.match(TOKEN_SPLIT_REGEX) || [],
    [sentenceText],
  );
  const tokenOffsets = useMemo(() => {
    const offsets = [0];
    tokens.forEach((token) =>
      offsets.push(offsets[offsets.length - 1] + token.length),
    );
    return offsets;
  }, [tokens]);

  // 构建词汇索引映射
  const { wordIndexMap, normalizedWords } = useMemo(() => {
    let wordCount = 0;
    const wordIndexMap: Record<number, number> = {};
    const normalizedWords: string[] = [];

    tokens.forEach((token, tokenIdx) => {
      if (isWordToken(token)) {
        wordIndexMap[wordCount] = tokenIdx;
        normalizedWords.push(normalizeWordToken(token));
        wordCount += 1;
      }
    });

    return { wordIndexMap, normalizedWords };
  }, [tokens]);

  // Match exact looked-up phrases independently from detected collocations.
  const studiedPhraseMatches = useMemo(() => {
    if (
      !showHighlights ||
      !studiedPhraseMeta.length ||
      !normalizedWords.length
    ) {
      return [];
    }

    const candidates: RenderStudyPhrase[] = [];
    studiedPhraseMeta.forEach((studied) => {
      if (
        !studied.normalized ||
        normalizedKnownSet.has(studied.normalized) ||
        studied.tokens.length < 2 ||
        studied.tokens.length > normalizedWords.length
      ) {
        return;
      }

      for (
        let start = 0;
        start <= normalizedWords.length - studied.tokens.length;
        start++
      ) {
        let matched = true;
        for (let offset = 0; offset < studied.tokens.length; offset++) {
          if (normalizedWords[start + offset] !== studied.tokens[offset]) {
            matched = false;
            break;
          }
        }

        if (matched) {
          candidates.push({
            normalized: studied.normalized,
            start_word_idx: start,
            end_word_idx: start + studied.tokens.length - 1,
            isWordbook: studied.isWordbook,
          });
        }
      }
    });

    candidates.sort((a, b) => {
      const aLen = a.end_word_idx - a.start_word_idx;
      const bLen = b.end_word_idx - b.start_word_idx;
      if (aLen !== bLen) return bLen - aLen;
      return a.start_word_idx - b.start_word_idx;
    });

    const usedIndices = new Set<number>();
    const result: RenderStudyPhrase[] = [];
    candidates.forEach((candidate) => {
      for (
        let idx = candidate.start_word_idx;
        idx <= candidate.end_word_idx;
        idx++
      ) {
        if (usedIndices.has(idx)) {
          return;
        }
      }

      result.push(candidate);
      for (
        let idx = candidate.start_word_idx;
        idx <= candidate.end_word_idx;
        idx++
      ) {
        usedIndices.add(idx);
      }
    });

    return result;
  }, [normalizedKnownSet, normalizedWords, showHighlights, studiedPhraseMeta]);

  const wordToStudyPhrase = useMemo(() => {
    const map: Record<number, RenderStudyPhrase> = {};
    studiedPhraseMatches.forEach((phrase) => {
      for (let i = phrase.start_word_idx; i <= phrase.end_word_idx; i++) {
        map[i] = phrase;
      }
    });
    return map;
  }, [studiedPhraseMatches]);

  // 过滤重叠的搭配词组
  const filteredCollocations = useMemo(() => {
    const usedIndices = new Set<number>();
    const result: RenderCollocation[] = [];

    const sorted = (collocations || [])
      .map((coll) => ({
        ...coll,
        isStudiedPhrase: isStudiedCollocation(coll.text),
      }))
      .sort((a, b) => {
        if (a.isStudiedPhrase !== b.isStudiedPhrase) {
          return a.isStudiedPhrase ? -1 : 1;
        }

        const aLen = a.end_word_idx - a.start_word_idx;
        const bLen = b.end_word_idx - b.start_word_idx;
        if (aLen !== bLen) return bLen - aLen;

        const aConfidence = a.confidence ?? 0;
        const bConfidence = b.confidence ?? 0;
        if (aConfidence !== bConfidence) return bConfidence - aConfidence;

        return a.start_word_idx - b.start_word_idx;
      });

    for (const coll of sorted) {
      let hasOverlap = false;
      for (let i = coll.start_word_idx; i <= coll.end_word_idx; i++) {
        if (usedIndices.has(i)) {
          hasOverlap = true;
          break;
        }
      }

      if (!hasOverlap) {
        result.push(coll);
        for (let i = coll.start_word_idx; i <= coll.end_word_idx; i++) {
          usedIndices.add(i);
        }
      }
    }

    return result;
  }, [collocations, isStudiedCollocation]);

  // 构建词汇到搭配的映射
  const wordToCollocation = useMemo(() => {
    const map: Record<number, RenderCollocation> = {};
    filteredCollocations.forEach((coll) => {
      for (let i = coll.start_word_idx; i <= coll.end_word_idx; i++) {
        map[i] = coll;
      }
    });
    return map;
  }, [filteredCollocations]);

  // 渲染 tokens
  const rendered = useMemo(() => {
    const result: React.ReactNode[] = [];
    const wordWiseTerms = new Set<string>();
    const wordWiseCollocationTerms = new Set<string>();
    const richTokenRange = (
      startToken: number,
      endTokenExclusive: number,
      keyPrefix: string,
    ) =>
      renderInlineTextRange(
        sentenceText,
        inlineSpans,
        tokenOffsets[startToken] || 0,
        tokenOffsets[endTokenExclusive] ?? sentenceText.length,
        keyPrefix,
      );
    const renderLookupRuns = (
      startToken: number,
      endTokenExclusive: number,
      keyPrefix: string,
      keyWord?: string,
      highlighted = false,
    ) => {
      const rangeStart = tokenOffsets[startToken] || 0;
      const rangeEnd = tokenOffsets[endTokenExclusive] ?? sentenceText.length;
      const runs = splitReadingLookupRuns(
        sentenceText.slice(rangeStart, rangeEnd),
      );
      if (!runs.some((run) => run.lookupText)) {
        return richTokenRange(startToken, endTokenExclusive, keyPrefix);
      }

      return runs.map((run) => {
        const canLookup = Boolean(
          run.lookupText &&
          interactiveWords &&
          (interactiveLookupScope === "all" || highlighted),
        );
        const exposedLookupText =
          interactiveLookupScope === "all" || canLookup
            ? run.lookupText
            : undefined;

        return (
          <span
            key={`${keyPrefix}-lookup-${run.start}`}
            data-word={exposedLookupText}
            data-sentence={exposedLookupText ? sentenceText : undefined}
            data-key-word={exposedLookupText ? keyWord : undefined}
            className={
              canLookup
                ? "reading-word cursor-pointer hover:text-action-primary-bg"
                : undefined
            }
          >
            {renderInlineTextRange(
              sentenceText,
              inlineSpans,
              rangeStart + run.start,
              rangeStart + run.end,
              `${keyPrefix}-lookup-${run.start}`,
            )}
          </span>
        );
      });
    };
    let wordIdx = 0;
    let i = 0;

    while (i < tokens.length) {
      const token = tokens[i];

      // 空白字符
      if (!/\S/.test(token)) {
        result.push(
          <span key={`ws-${i}`}>{richTokenRange(i, i + 1, `ws-${i}`)}</span>,
        );
        i++;
        continue;
      }

      // 非单词标点等字符
      if (!isWordToken(token)) {
        result.push(
          <span key={`tok-${i}`}>{richTokenRange(i, i + 1, `tok-${i}`)}</span>,
        );
        i++;
        continue;
      }

      // 检查搭配词组
      const collocInfo = wordToCollocation[wordIdx];
      const studyPhraseInfo = wordToStudyPhrase[wordIdx];
      const shouldExpandStudiedPhraseToCollocation =
        !!collocInfo &&
        collocInfo.isStudiedPhrase &&
        !!studyPhraseInfo &&
        wordIdx === collocInfo.start_word_idx &&
        wordIdx === studyPhraseInfo.start_word_idx &&
        collocInfo.end_word_idx >= studyPhraseInfo.end_word_idx;

      if (
        studyPhraseInfo &&
        wordIdx === studyPhraseInfo.start_word_idx &&
        !shouldExpandStudiedPhraseToCollocation
      ) {
        const phraseStartTokenIdx = i;
        let endTokenIdx = i;

        for (
          let wIdx = studyPhraseInfo.start_word_idx;
          wIdx <= studyPhraseInfo.end_word_idx;
          wIdx++
        ) {
          const tokenIdx = wordIndexMap[wIdx];
          endTokenIdx = tokenIdx + 1;
        }

        const phraseText = studyPhraseInfo.normalized;
        const phraseLookupText = isReadingLookupEligible(phraseText)
          ? normalizeReadingLookupText(phraseText)
          : undefined;
        const phraseCanLookup = interactiveWords && Boolean(phraseLookupText);
        const exposedPhraseLookupText =
          interactiveLookupScope === "all" || phraseCanLookup
            ? phraseLookupText
            : undefined;
        if (phraseCanLookup && phraseLookupText)
          wordWiseTerms.add(phraseLookupText);
        const phraseClassName = studyPhraseInfo.isWordbook
          ? `${phraseCanLookup ? "reading-word cursor-pointer hover:text-text-primary" : ""} px-1 py-0.5 rounded text-text-primary border-b-[1.5px] border-dotted border-action-primary-bg/70 bg-action-primary-bg/5`.trim()
          : `${phraseCanLookup ? "reading-word cursor-pointer hover:text-text-primary" : ""} study-highlight study-highlight-warm ${isEmphasizedStudyPhrase(studyPhraseInfo.normalized) ? "study-highlight-emphasized" : ""} px-1 py-0.5 rounded text-text-primary`.trim();
        result.push(
          <span
            key={`study-phrase-${studyPhraseInfo.start_word_idx}`}
            data-word={exposedPhraseLookupText}
            data-sentence={exposedPhraseLookupText ? sentenceText : undefined}
            data-lexical-highlight="true"
            data-study-phrase={studyPhraseInfo.isWordbook ? undefined : "true"}
            data-wordbook-phrase={
              studyPhraseInfo.isWordbook ? "true" : undefined
            }
            className={phraseClassName}
            title={
              !phraseCanLookup
                ? undefined
                : studyPhraseInfo.isWordbook
                  ? "From your imported Wordbook"
                  : "You looked this phrase up during study"
            }
          >
            {phraseLookupText
              ? richTokenRange(
                  phraseStartTokenIdx,
                  endTokenIdx,
                  `study-phrase-${studyPhraseInfo.start_word_idx}`,
                )
              : renderLookupRuns(
                  phraseStartTokenIdx,
                  endTokenIdx,
                  `study-phrase-${studyPhraseInfo.start_word_idx}`,
                  undefined,
                  true,
                )}
          </span>,
        );

        wordIdx = studyPhraseInfo.end_word_idx + 1;
        i = endTokenIdx;
        continue;
      }

      const collocationTextRaw = (collocInfo?.text || "").toLowerCase().trim();
      const collocationLookupKey = collocationTextRaw.replace(/\s+/g, " ");
      const isKnownCollocation =
        !!collocInfo &&
        (normalizedKnownSet.has(collocationLookupKey) ||
          normalizedKnownSet.has(normalizePhrase(collocationTextRaw)));
      const suppressCollocationForStudyWord =
        !!collocInfo &&
        showHighlights &&
        !collocInfo.isStudiedPhrase &&
        (() => {
          for (
            let wIdx = collocInfo.start_word_idx;
            wIdx <= collocInfo.end_word_idx;
            wIdx++
          ) {
            const tokenIdx = wordIndexMap[wIdx];
            if (tokenIdx === undefined) continue;
            const normalizedWord = normalizeWordToken(tokens[tokenIdx]);
            if (normalizedWord && studyWordSet?.has(normalizedWord)) {
              return true;
            }
          }
          return false;
        })();

      if (
        collocInfo &&
        wordIdx === collocInfo.start_word_idx &&
        !suppressCollocationForStudyWord &&
        !isKnownCollocation
      ) {
        // 渲染整个搭配词组
        const collocationStartTokenIdx = i;
        let endTokenIdx = i;

        for (
          let wIdx = collocInfo.start_word_idx;
          wIdx <= collocInfo.end_word_idx;
          wIdx++
        ) {
          const tokenIdx = wordIndexMap[wIdx];
          endTokenIdx = tokenIdx + 1;
        }

        const phraseText = collocationLookupKey;
        const phraseLookupText = isReadingLookupEligible(phraseText)
          ? normalizeReadingLookupText(phraseText)
          : undefined;
        const phraseCanLookup = interactiveWords && Boolean(phraseLookupText);
        const exposedPhraseLookupText =
          interactiveLookupScope === "all" || phraseCanLookup
            ? phraseLookupText
            : undefined;
        const isStudiedPhrase = showHighlights && collocInfo.isStudiedPhrase;
        if (phraseCanLookup && phraseLookupText) {
          (isStudiedPhrase ? wordWiseTerms : wordWiseCollocationTerms).add(
            phraseLookupText,
          );
        }

        // Studied phrases keep amber background and also preserve detected-collocation dashed cue.
        const phraseClassName = isStudiedPhrase
          ? `${phraseCanLookup ? "reading-word cursor-pointer hover:text-text-primary" : ""} study-highlight study-highlight-warm ${isEmphasizedStudyPhrase(collocationTextRaw) ? "study-highlight-emphasized" : ""} px-1 py-0.5 rounded text-text-primary`.trim()
          : `${phraseCanLookup ? "reading-word cursor-pointer hover:text-text-primary" : ""} px-0.5 border-b-[1.5px] border-solid border-text-primary/70`.trim();

        result.push(
          <span
            key={`coll-${collocInfo.start_word_idx}`}
            data-word={exposedPhraseLookupText}
            data-key-word={
              exposedPhraseLookupText ? collocInfo.key_word : undefined
            }
            data-sentence={exposedPhraseLookupText ? sentenceText : undefined}
            data-collocation="true"
            data-lexical-highlight={isStudiedPhrase ? "true" : undefined}
            className={phraseClassName}
            title={
              !phraseCanLookup
                ? undefined
                : isStudiedPhrase
                  ? `📚 Studying + detected collocation: ${collocInfo.text}`
                  : `Phrase: ${collocInfo.text}`
            }
          >
            {phraseLookupText
              ? richTokenRange(
                  collocationStartTokenIdx,
                  endTokenIdx,
                  `coll-${collocInfo.start_word_idx}`,
                )
              : renderLookupRuns(
                  collocationStartTokenIdx,
                  endTokenIdx,
                  `coll-${collocInfo.start_word_idx}`,
                  collocInfo.key_word,
                  true,
                )}
          </span>,
        );

        wordIdx = collocInfo.end_word_idx + 1;
        i = endTokenIdx;
        continue;
      }

      // 跳过已在搭配中的词
      if (
        collocInfo &&
        !suppressCollocationForStudyWord &&
        !isKnownCollocation
      ) {
        wordIdx++;
        i++;
        continue;
      }

      // 普通单词
      const clean = normalizeWordToken(token);
      const isWord = isWordToken(clean);

      if (!isWord) {
        result.push(
          <span key={`tok-${i}`}>{richTokenRange(i, i + 1, `tok-${i}`)}</span>,
        );
      } else {
        const isKnown = normalizedKnownSet.has(clean);
        const lookupText = isReadingLookupEligible(clean)
          ? normalizeReadingLookupText(clean)
          : undefined;
        const isVocabHighlighted =
          !isKnown && showHighlights && highlightSet?.has(clean);
        const isStudyWordHighlighted =
          !isKnown && showHighlights && studyWordSet?.has(clean);
        const canLookup = Boolean(
          lookupText &&
          interactiveWords &&
          (interactiveLookupScope === "all" ||
            isVocabHighlighted ||
            isStudyWordHighlighted),
        );
        const exposedLookupText =
          interactiveLookupScope === "all" || canLookup
            ? lookupText
            : undefined;

        if (
          canLookup &&
          lookupText &&
          (isVocabHighlighted || isStudyWordHighlighted)
        )
          wordWiseTerms.add(lookupText);

        // Priority: Study word (amber underline) > Vocab highlight (green) > Normal
        let className = `${canLookup ? "reading-word cursor-pointer" : ""} px-0.5 `;
        if (isStudyWordHighlighted) {
          // Study-highlight words use the same visual language as studied phrases
          className += `study-highlight study-highlight-warm ${normalizedEmphasizedStudyWordSet.has(clean) ? "study-highlight-emphasized" : ""} text-text-primary rounded ${canLookup ? "hover:text-text-primary" : ""}`;
        } else if (isVocabHighlighted) {
          className +=
            "text-text-primary border-b-[1.5px] border-dotted border-action-primary-bg/70 bg-action-primary-bg/5 rounded-[2px]";
        } else if (canLookup) {
          className += "hover:text-action-primary-bg";
        }

        result.push(
          <span
            key={`word-${i}`}
            data-word={exposedLookupText}
            data-sentence={exposedLookupText ? sentenceText : undefined}
            data-lexical-highlight={
              isVocabHighlighted || isStudyWordHighlighted ? "true" : undefined
            }
            className={className}
            title={
              !canLookup
                ? undefined
                : isStudyWordHighlighted
                  ? "📚 You looked this up during study"
                  : isVocabHighlighted
                    ? "📘 From your imported wordbook"
                    : undefined
            }
          >
            {lookupText
              ? richTokenRange(i, i + 1, `word-${i}`)
              : renderLookupRuns(i, i + 1, `word-${i}`)}
          </span>,
        );
      }

      if (isWord) {
        wordIdx++;
      }
      i++;
    }

    return {
      nodes: result,
      terms: [...wordWiseTerms],
      collocationTerms: [...wordWiseCollocationTerms],
    };
  }, [
    tokens,
    wordToCollocation,
    wordToStudyPhrase,
    wordIndexMap,
    showHighlights,
    highlightSet,
    studyWordSet,
    normalizedEmphasizedStudyWordSet,
    isEmphasizedStudyPhrase,
    normalizedKnownSet,
    sentenceText,
    interactiveWords,
    interactiveLookupScope,
    inlineSpans,
    tokenOffsets,
  ]);

  if (!text) return null;

  // Paragraph owners supply spacing; sentence interactions stay inline.
  const Container = inline ? "span" : "p";
  const spacingClass = inline ? "" : compactSpacing ? "mb-1" : "mb-6";
  const sentenceClass = unclearInfo
    ? `${spacingClass} cursor-pointer hover:bg-opacity-20 break-words [overflow-wrap:anywhere] ${getUnclearSentenceClass(unclearInfo.unclear_choice)}`
    : `${spacingClass} break-words [overflow-wrap:anywhere]`;

  return (
    <Container
      dir="ltr"
      className={`${sentenceClass} ${wordWise && !inline ? "reading-wordwise-paragraph" : ""} ${reviewSelected ? "rounded bg-action-primary-bg/5" : ""}`}
      title={
        unclearInfo
          ? `❓ Click to see explanation (${unclearInfo.unclear_choice || "unclear"})`
          : undefined
      }
      data-review-selectable={reviewSelectable ? "true" : undefined}
      data-review-sentence-idx={reviewSelectable ? sentenceIndex : undefined}
      data-unclear-sentence={unclearInfo ? "true" : undefined}
      data-sentence-text={
        unclearInfo || reviewSelectable ? sentenceText : undefined
      }
      data-unclear-choice={unclearInfo?.unclear_choice}
    >
      {rendered.nodes}
      {reviewSelected ? (
        <button
          type="button"
          data-sentence-help="true"
          aria-label={t("learning:reviewWorkspace.help")}
          className="ms-1 inline-flex h-6 w-6 items-center justify-center rounded-full border border-action-primary-bg/30 align-super font-sans text-xs font-semibold text-action-primary-bg hover:bg-action-primary-bg/10"
        >
          ?
        </button>
      ) : null}
      {wordWise ? (
        <ReadingWordWiseTips
          sentence={sentenceText}
          terms={rendered.terms}
          collocationTerms={rendered.collocationTerms}
        />
      ) : null}
    </Container>
  );
}, arePropsEqual);

export default SentenceBlock;
