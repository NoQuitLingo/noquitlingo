import {
  createReadingActivityContribution,
  type ActivityContributionV1,
  type LookupSelectionActivityState,
} from "@noquitlingo/shared/current-activity";
import { getActivityPlatform } from "./platform";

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
  core_revision?: string;
  sentences?: Array<string | { text?: string }>;
  blocks?: ReadingBlockInput[];
  metadata?: { filename?: string; source_item_id?: string } & Record<
    string,
    unknown
  >;
}
export interface BuildReadingActivityContributionInput {
  article: ReadingArticleInput | null | undefined;
  learningLanguage?:
    import("@noquitlingo/language-core").LearningLanguage | null;
  visibleRange?: { start: number; end: number } | null;
  selectedLookup?: LookupSelectionActivityState;
  recentLookups?: LookupSelectionActivityState[];
  mode?: "article" | "source" | "review" | string;
  updatedAt?: string;
}
function normalizeText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}
// Content owners replace immutable article snapshots. Reuse the adapter array
// so the shared window builder can reuse its indexed/normalized snapshot too.
const sentenceSnapshots = new WeakMap<ReadingArticleInput, string[]>();
function prepareReadingSentences(article: ReadingArticleInput): string[] {
  const cached = sentenceSnapshots.get(article);
  if (cached) return cached;
  const blockSentences = (article.blocks || [])
    .flatMap((block) =>
      Array.isArray(block.sentences) ? block.sentences.map(normalizeText) : [],
    )
    .filter(Boolean);
  const prepared =
    blockSentences.length > 0
      ? blockSentences
      : (article.sentences || [])
          .map((sentence) =>
            normalizeText(
              typeof sentence === "string" ? sentence : sentence.text,
            ),
          )
          .filter(Boolean);
  sentenceSnapshots.set(article, prepared);
  return prepared;
}
export function collectReadingSentences(
  article: ReadingArticleInput | null | undefined,
): string[] {
  // Public collectors still return an independently mutable array.
  return article ? [...prepareReadingSentences(article)] : [];
}
function clampRange(
  range: { start: number; end: number } | null | undefined,
  count: number,
): { start: number; end: number } | undefined {
  if (!range || count <= 0) return undefined;
  const start = Math.max(0, Math.min(count - 1, Math.floor(range.start)));
  return {
    start,
    end: Math.max(start, Math.min(count - 1, Math.floor(range.end))),
  };
}
export function buildReadingActivityContribution(
  input: BuildReadingActivityContributionInput,
): ActivityContributionV1 | null {
  const article = input.article;
  if (!article?.id) return null;
  const sentences = prepareReadingSentences(article);
  const sentenceCount = Math.max(
    Number(article.sentence_count || 0),
    sentences.length,
  );
  return createReadingActivityContribution({
    id: "web:reading-mode",
    platform: getActivityPlatform(),
    title: article.title,
    priority: 40,
    updatedAt: input.updatedAt,
    resource: {
      type: "article",
      id: article.id,
      title: article.title,
      sourceId: article.metadata?.source_item_id || article.metadata?.filename,
      sourceTitle: article.metadata?.filename,
      learningLanguage: input.learningLanguage,
      revision: article.core_revision,
    },
    sentences,
    sentenceCount,
    visibleRange: clampRange(input.visibleRange, sentenceCount),
    selectedLookup: input.selectedLookup,
    recentLookups: input.recentLookups,
    mode: input.mode,
  });
}
