import type {
  LearningContextSurface,
  LookupSelectionContext,
  SentenceSnippetContext,
} from "@lumoralingo/shared";

interface ReadingBlockInput {
  type?: string;
  text?: string;
  sentences?: string[];
}

interface ReadingArticleInput {
  id: string;
  title: string;
  source_type?: string;
  sentence_count?: number;
  sentences?: Array<string | { text?: string }>;
  blocks?: ReadingBlockInput[];
  metadata?: {
    filename?: string;
    source_item_id?: string;
  } & Record<string, unknown>;
}

export interface BuildReadingLearningContextSurfaceInput {
  article: ReadingArticleInput | null | undefined;
  visibleRange?: { start: number; end: number } | null;
  selectedLookup?: LookupSelectionContext;
  recentLookups?: LookupSelectionContext[];
  mode?: "article" | "source" | "review" | string;
  updatedAt?: string;
}

function normalizeText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

export function collectReadingSentences(
  article: ReadingArticleInput | null | undefined,
): string[] {
  if (!article) return [];
  const blockSentences: string[] = [];
  for (const block of article.blocks || []) {
    if (!Array.isArray(block.sentences)) continue;
    for (const sentence of block.sentences) {
      const text = normalizeText(sentence);
      if (text) blockSentences.push(text);
    }
  }
  if (blockSentences.length > 0) return blockSentences;

  return (article.sentences || [])
    .map((sentence) =>
      typeof sentence === "string" ? sentence : normalizeText(sentence.text),
    )
    .map(normalizeText)
    .filter(Boolean);
}

function clampRange(
  range: { start: number; end: number } | null | undefined,
  sentenceCount: number,
): { start: number; end: number } | undefined {
  if (!range || sentenceCount <= 0) return undefined;
  const start = Math.max(0, Math.min(sentenceCount - 1, Math.floor(range.start)));
  const end = Math.max(start, Math.min(sentenceCount - 1, Math.floor(range.end)));
  return { start, end };
}

function buildSentenceWindow(
  sentences: string[],
  visibleRange: { start: number; end: number } | undefined,
  selectedLookup?: LookupSelectionContext,
): SentenceSnippetContext[] {
  if (!sentences.length) return [];

  const selectedIndex =
    typeof selectedLookup?.sentenceIndex === "number"
      ? Math.max(0, Math.min(sentences.length - 1, selectedLookup.sentenceIndex))
      : null;
  const anchorStart = visibleRange?.start ?? selectedIndex ?? 0;
  const anchorEnd = visibleRange?.end ?? selectedIndex ?? Math.min(9, sentences.length - 1);
  const windowSize = 10;
  const midpoint = Math.floor((anchorStart + anchorEnd) / 2);
  const start = Math.max(
    0,
    Math.min(sentences.length - windowSize, midpoint - Math.floor(windowSize / 2)),
  );
  const end = Math.min(sentences.length - 1, start + windowSize - 1);

  return sentences.slice(start, end + 1).map((text, offset) => ({
    index: start + offset,
    text,
  }));
}

export function buildReadingLearningContextSurface(
  input: BuildReadingLearningContextSurfaceInput,
): LearningContextSurface | null {
  const article = input.article;
  if (!article?.id) return null;

  const sentences = collectReadingSentences(article);
  const sentenceCount = Math.max(
    Number(article.sentence_count || 0),
    sentences.length,
  );
  const visibleRange = clampRange(input.visibleRange, sentenceCount);
  const snippets = buildSentenceWindow(
    sentences,
    visibleRange,
    input.selectedLookup,
  );
  const currentSentence =
    typeof input.selectedLookup?.sentenceIndex === "number"
      ? snippets.find(
          (sentence) => sentence.index === input.selectedLookup?.sentenceIndex,
        ) ||
        (sentences[input.selectedLookup.sentenceIndex]
          ? {
              index: input.selectedLookup.sentenceIndex,
              text: sentences[input.selectedLookup.sentenceIndex],
            }
          : undefined)
      : visibleRange
        ? snippets.find((sentence) => sentence.index === visibleRange.start)
        : undefined;

  return {
    id: "web:reading-mode",
    platform: "web",
    kind: "reading",
    title: article.title,
    priority: 40,
    updatedAt: input.updatedAt || new Date().toISOString(),
    resource: {
      type: "article",
      id: article.id,
      title: article.title,
      sourceId: article.metadata?.source_item_id || article.metadata?.filename,
      sourceTitle: article.metadata?.filename,
    },
    focus: {
      type: "reading",
      mode: input.mode || "article",
      sentenceCount,
      visibleRange,
      sentences: snippets,
      selectedLookup: input.selectedLookup,
      currentSentence,
      recentLookups: input.recentLookups?.slice(0, 5),
    },
  };
}
