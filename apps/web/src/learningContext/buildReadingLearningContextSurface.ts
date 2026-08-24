import {
  createReadingLearningContextSurface,
  type LearningContextSurface,
  type LookupSelectionContext,
} from "@lumoralingo/shared";
import { getLearningContextPlatform } from "./platform";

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
  const start = Math.max(
    0,
    Math.min(sentenceCount - 1, Math.floor(range.start)),
  );
  const end = Math.max(
    start,
    Math.min(sentenceCount - 1, Math.floor(range.end)),
  );
  return { start, end };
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

  return createReadingLearningContextSurface({
    id: "web:reading-mode",
    platform: getLearningContextPlatform(),
    title: article.title,
    priority: 40,
    updatedAt: input.updatedAt,
    resource: {
      type: "article",
      id: article.id,
      title: article.title,
      sourceId: article.metadata?.source_item_id || article.metadata?.filename,
      sourceTitle: article.metadata?.filename,
    },
    sentences,
    sentenceCount,
    visibleRange: clampRange(input.visibleRange, sentenceCount),
    selectedLookup: input.selectedLookup,
    recentLookups: input.recentLookups,
    mode: input.mode,
  });
}
