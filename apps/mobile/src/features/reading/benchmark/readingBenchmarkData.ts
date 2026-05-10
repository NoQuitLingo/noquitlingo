import {
  filterCollocationsByLevel,
  normalizeStudyHighlights,
  type ArticleDetail,
  type Collocation,
  type CollocationDisplayLevel,
  type CollocationStore,
} from "@lumoralingo/shared";

import {
  filterOutMasteredLookupItems,
  getMasteredLookupTexts,
  mapReadingLookupLogsToItems,
  type ReadingLookupItem,
} from "../lookupItems";
import { buildReadingRenderArticle } from "../renderArticle";
import {
  readingBenchmarkCollocationsBySentence,
  readingBenchmarkHarSummary,
  readingBenchmarkLookupLogs,
  readingBenchmarkPrefetchSentences,
  readingBenchmarkRawArticle,
} from "./readingBenchmarkFixture.generated";

export interface ReadingBenchmarkData {
  sourceId: string;
  corpusVariant: string;
  repeatCount: number;
  article: ArticleDetail;
  renderArticle: ArticleDetail;
  allSentences: string[];
  lookupLogs: typeof readingBenchmarkLookupLogs;
  lookupItems: ReadingLookupItem[];
  masteredLookupTexts: Set<string>;
  collocationsBySentence: Record<string, Collocation[]>;
  collocationSentenceCount: number;
  collocationCount: number;
  prefetchSentences: string[];
  harSummary: typeof readingBenchmarkHarSummary;
}

export interface ReadingBenchmarkDataOptions {
  repeatCount?: number;
}

const normalizeSentence = (sentence: string): string =>
  sentence.replace(/\s+/g, " ").trim();

const collectArticleSentences = (article: ArticleDetail): string[] => {
  const sentences: string[] = [];
  article.blocks?.forEach((block) => {
    if (block.type !== "paragraph" || !Array.isArray(block.sentences)) {
      return;
    }
    block.sentences.forEach((sentence) => {
      const normalized = normalizeSentence(sentence);
      if (normalized) {
        sentences.push(normalized);
      }
    });
  });
  return sentences;
};

const buildArticle = (): ArticleDetail => {
  const raw = readingBenchmarkRawArticle;
  const studyHighlightsSource =
    raw.studyHighlightSet || raw.study_highlights || [];
  const { studyHighlightMap, studyWordSet, studyPhraseSet } =
    normalizeStudyHighlights(studyHighlightsSource);
  const highlightSet: Record<string, number> =
    raw.highlightSet ||
    (Array.isArray(raw.highlights)
      ? raw.highlights.reduce<Record<string, number>>((acc, value) => {
          if (typeof value === "string") {
            const key = value.toLowerCase().trim();
            if (key) acc[key] = 1;
          }
          return acc;
        }, {})
      : {});

  return {
    ...raw,
    source_id: raw.source_id || readingBenchmarkHarSummary.sourceId,
    content: raw.content || raw.full_text || "",
    highlightSet,
    studyHighlightSet: studyHighlightMap,
    studyWordSet,
    studyPhraseSet,
    unclearSentenceMap: raw.unclearSentenceMap || raw.unclear_sentences || {},
    blocks: raw.blocks.map((block) =>
      block.type === "image" ? { ...block, image_path: "" } : block,
    ),
  };
};

const normalizeRepeatCount = (repeatCount: number | undefined): number => {
  if (typeof repeatCount !== "number" || !Number.isFinite(repeatCount)) {
    return 1;
  }
  return Math.max(1, Math.floor(repeatCount));
};

const repeatText = (
  text: string | undefined,
  repeatCount: number,
): string | undefined => {
  if (typeof text !== "string" || repeatCount <= 1) {
    return text;
  }
  return Array.from({ length: repeatCount }, () => text).join("\n\n");
};

const buildRepeatedArticle = (
  article: ArticleDetail,
  repeatCount: number,
): ArticleDetail => {
  if (repeatCount <= 1) {
    return article;
  }

  return {
    ...article,
    content: repeatText(article.content, repeatCount) || "",
    full_text: repeatText(article.full_text, repeatCount),
    blocks: Array.from({ length: repeatCount }).flatMap(() =>
      article.blocks.map((block) => ({ ...block })),
    ),
  };
};

const buildCollocationIndex = () => {
  const index = new Map<string, Collocation[]>();
  Object.entries(readingBenchmarkCollocationsBySentence).forEach(
    ([sentence, collocations]) => {
      index.set(normalizeSentence(sentence), collocations);
    },
  );
  return index;
};

const cachedDataByRepeatCount = new Map<number, ReadingBenchmarkData>();

export function getReadingBenchmarkData(
  options: ReadingBenchmarkDataOptions = {},
): ReadingBenchmarkData {
  const repeatCount = normalizeRepeatCount(options.repeatCount);
  const cachedData = cachedDataByRepeatCount.get(repeatCount);
  if (cachedData) {
    return cachedData;
  }

  const article = buildRepeatedArticle(buildArticle(), repeatCount);
  const sourceId = article.source_id || readingBenchmarkHarSummary.sourceId;
  const allSentences = collectArticleSentences(article);
  const resolveSentenceIndex = (sentence: string) => {
    const normalized = normalizeSentence(sentence);
    const index = allSentences.findIndex((candidate) => candidate === normalized);
    return index >= 0 ? index : 0;
  };
  const lookupItems = filterOutMasteredLookupItems(
    mapReadingLookupLogsToItems(
      readingBenchmarkLookupLogs,
      resolveSentenceIndex,
      sourceId,
    ),
  );
  const renderArticle = buildReadingRenderArticle(article, lookupItems) || article;
  const collocationCount = Object.values(
    readingBenchmarkCollocationsBySentence,
  ).reduce((total, items) => total + items.length, 0);

  const data = {
    sourceId,
    corpusVariant: repeatCount === 1 ? "baseline" : `repeat-${repeatCount}x`,
    repeatCount,
    article,
    renderArticle,
    allSentences,
    lookupLogs: readingBenchmarkLookupLogs,
    lookupItems,
    masteredLookupTexts: getMasteredLookupTexts(readingBenchmarkLookupLogs),
    collocationsBySentence: readingBenchmarkCollocationsBySentence,
    collocationSentenceCount: Object.keys(readingBenchmarkCollocationsBySentence)
      .length,
    collocationCount,
    prefetchSentences: readingBenchmarkPrefetchSentences,
    harSummary: readingBenchmarkHarSummary,
  };

  cachedDataByRepeatCount.set(repeatCount, data);
  return data;
}

export function createReadingBenchmarkCollocationStore(
  level: CollocationDisplayLevel = "full",
): CollocationStore {
  const collocationIndex = buildCollocationIndex();

  return {
    getCollocations: (sentence: string) => {
      const collocations = collocationIndex.get(normalizeSentence(sentence));
      if (!collocations) {
        return undefined;
      }
      return filterCollocationsByLevel(collocations, level);
    },
    getSentencesSnapshot: (sentences: string[]) =>
      sentences
        .map((sentence) => {
          const normalized = normalizeSentence(sentence);
          const count = collocationIndex.get(normalized)?.length || 0;
          return `${normalized}:${count}`;
        })
        .join("|"),
    subscribeSentences: () => () => undefined,
  };
}
