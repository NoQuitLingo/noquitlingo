import type { NativeReadingArticle } from "../native/types";

export const LONG_CHAPTER_SCALE = {
  imageCount: 2,
  knownWordCount: 5_000,
  normalizedParagraphCount: 200,
  normalizedNodeCount: 203,
  resumeSentenceIndex: 294,
  sentenceCount: 369,
  sourceParagraphCount: 53,
  studyPhraseCount: 500,
  studyWordCount: 1_000,
} as const;

export const longChapterScaleSentence =
  "Distance runners learn to keep a steady rhythm through difficult miles while noticing changes in breathing and weather.";

const longChapterScaleTitle = "Long Chapter Scale Fixture";

// 10 * 9 + 21 * 7 + 22 * 6 = 369 sentences. With the reader's
// two-sentences-per-node split this yields exactly 200 paragraph nodes.
const paragraphSentenceCounts = [
  ...Array.from({ length: 10 }, () => 9),
  ...Array.from({ length: 21 }, () => 7),
  ...Array.from({ length: 22 }, () => 6),
];

export function createLongChapterScaleArticle(): NativeReadingArticle {
  let sentenceIndex = 0;
  const blocks: Array<Record<string, unknown>> = [];

  paragraphSentenceCounts.forEach((sentenceCount, paragraphIndex) => {
    if (paragraphIndex === 17 || paragraphIndex === 35) {
      blocks.push({
        type: "image",
        block_id: `image-${paragraphIndex}`,
        image_path: `images/chapter-2-${paragraphIndex}.jpg`,
      });
    }

    blocks.push({
      type: "paragraph",
      block_id: `paragraph-${paragraphIndex}`,
      sentences: Array.from({ length: sentenceCount }, () => {
        sentenceIndex += 1;
        return longChapterScaleSentence;
      }),
      text: Array.from(
        { length: sentenceCount },
        () => longChapterScaleSentence,
      ).join(" "),
    });
  });

  if (sentenceIndex !== LONG_CHAPTER_SCALE.sentenceCount) {
    throw new Error(`Invalid long-chapter fixture: ${sentenceIndex} sentences`);
  }

  return {
    id: "benchmark:long-chapter",
    source_id: "benchmark:long-chapter:2",
    source_type: "epub",
    title: longChapterScaleTitle,
    content: "",
    blocks,
    sentence_count: LONG_CHAPTER_SCALE.sentenceCount,
    word_count: 6_306,
    highlightSet: {},
    studyHighlightSet: {},
    studyWordSet: new Set<string>(),
    studyPhraseSet: new Set<string>(),
    unclearSentenceMap: {},
    metadata: { filename: "long-chapter-scale.epub" },
  } as unknown as NativeReadingArticle;
}

export function createLongChapterScaleDecorations() {
  const knownWords = new Set(
    Array.from(
      { length: LONG_CHAPTER_SCALE.knownWordCount - 1 },
      (_, index) => `known-entry-${index}`,
    ),
  );
  knownWords.add("weather");

  return {
    highlightSet: new Set(["difficult", "breathing"]),
    knownWords,
    studyPhraseSet: new Set(
      Array.from(
        { length: LONG_CHAPTER_SCALE.studyPhraseCount },
        (_, index) => `synthetic benchmark phrase ${index}`,
      ),
    ),
    studyWordSet: new Set([
      "rhythm",
      ...Array.from(
        { length: LONG_CHAPTER_SCALE.studyWordCount - 1 },
        (_, index) => `study-entry-${index}`,
      ),
    ]),
  };
}
