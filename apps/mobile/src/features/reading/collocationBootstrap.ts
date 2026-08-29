import type {
  ArticleDetail,
  InitialCollocationEntry,
} from "@lumoralingo/shared";

export type ReadingCollocationBootstrapMode = "on" | "off";

export const READING_COLLOCATION_BOOTSTRAP_PREVIEW_KEY =
  "lumoralingo:preview:reading-collocation-bootstrap:v1";

type BootstrapEntry = NonNullable<
  NonNullable<ArticleDetail["collocation_bootstrap"]>["entries"]
>[number];
type BootstrapCollocation = NonNullable<BootstrapEntry["collocations"]>[number];

function normalizeBootstrapCollocation(
  collocation: BootstrapCollocation,
): InitialCollocationEntry["collocations"][number] {
  return {
    text: collocation.text,
    start_word_idx: collocation.start_word_idx,
    end_word_idx: collocation.end_word_idx,
    difficulty: collocation.difficulty,
    ...(typeof collocation.reasoning === "string"
      ? { reasoning: collocation.reasoning }
      : {}),
    ...(typeof collocation.key_word === "string"
      ? { key_word: collocation.key_word }
      : {}),
    ...(typeof collocation.confidence === "number"
      ? { confidence: collocation.confidence }
      : {}),
  };
}

export function getReadingArticleSentences(
  article: ArticleDetail | null | undefined,
): string[] {
  if (!article?.blocks) return [];
  const sentences: string[] = [];
  article.blocks.forEach((block) => {
    if (block.type !== "paragraph" || !Array.isArray(block.sentences)) return;
    block.sentences.forEach((sentence) => {
      const normalized = sentence?.trim();
      if (normalized) sentences.push(normalized);
    });
  });
  return sentences;
}

export function isReadingCollocationBootstrapEligible(
  sourceId: string,
): boolean {
  const separatorIndex = sourceId.indexOf(":");
  const sourceType =
    separatorIndex > 0 ? sourceId.slice(0, separatorIndex) : "epub";
  return sourceType === "epub";
}

export function buildInitialReadingCollocationEntries(
  article: ArticleDetail | null | undefined,
  sentences = getReadingArticleSentences(article),
): InitialCollocationEntry[] {
  const entries = article?.collocation_bootstrap?.entries;
  if (!Array.isArray(entries) || !sentences.length) return [];

  return entries.flatMap((entry) => {
    if (
      !Number.isInteger(entry.sentence_index) ||
      entry.sentence_index < 0 ||
      entry.sentence_index >= sentences.length ||
      !Array.isArray(entry.collocations)
    ) {
      return [];
    }
    return [
      {
        sentence: sentences[entry.sentence_index],
        collocations: entry.collocations.map(normalizeBootstrapCollocation),
      },
    ];
  });
}

export function getReadingCollocationCacheScopeKey(
  article: ArticleDetail | null | undefined,
  bootstrapEnabled: boolean,
): string {
  if (!article) return "";
  const sourceId = String(article.source_id || article.id || "").trim();
  if (!sourceId) return "";
  return `${sourceId}:${bootstrapEnabled ? "bootstrap" : "baseline"}`;
}

export function resolveReadingCollocationBootstrapEnabled({
  isReviewMode,
  previewDiagnosticsEnabled,
  storedPreviewMode,
}: {
  isReviewMode: boolean;
  previewDiagnosticsEnabled: boolean;
  storedPreviewMode: string | null;
}): boolean {
  if (isReviewMode) return false;
  if (!previewDiagnosticsEnabled) return true;
  return storedPreviewMode !== "off";
}
