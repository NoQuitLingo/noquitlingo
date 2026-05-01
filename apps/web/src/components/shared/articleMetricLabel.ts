import { getEpubUnitMetricLabel } from "@lumoralingo/shared";

type ArticleProgress = {
  anchor?: { kind: "sentence" | "page"; index: number } | null;
  studied_count?: number | null;
  current_index?: number | null;
  total?: number | null;
  updated_at?: string | null;
};

export type UnifiedArticleMetricItem = {
  content_profile?: string | null;
  sentence_count?: number | null;
  word_count?: number | null;
  progress_unit?: string | null;
  content_progress?: ArticleProgress | null;
  study_progress?: ArticleProgress | null;
  reading_progress?: ArticleProgress | null;
};

function shouldUseProfileLabel(article: UnifiedArticleMetricItem): boolean {
  return (
    article.content_profile === "image_pages" ||
    article.content_profile === "fixed_layout" ||
    article.content_profile === "mixed"
  );
}

export function getUnifiedArticleMetricLabel(
  article: UnifiedArticleMetricItem,
): string {
  if (shouldUseProfileLabel(article)) {
    return getEpubUnitMetricLabel(article);
  }

  if (article.sentence_count) {
    return `${article.sentence_count} sentences`;
  }

  if (article.word_count) {
    return `${article.word_count} words`;
  }

  return "Read Article";
}

export function getUnifiedArticleProgressLabel(
  article: UnifiedArticleMetricItem,
): string {
  const progressCount = article.content_progress?.current_index || 0;
  const progressTotal = article.content_progress?.total || 0;
  const progressUnit =
    article.content_progress?.anchor?.kind ||
    (article.progress_unit === "page" ||
    article.content_profile === "image_pages" ||
    article.content_profile === "fixed_layout"
      ? "page"
      : "sentence");
  const unitLabel = progressUnit === "page" ? "pages" : "sentences";

  if (progressCount > 0 && progressTotal) {
    return `${progressCount}/${progressTotal} progress`;
  }

  if (progressTotal) {
    return `${progressTotal} ${unitLabel}`;
  }

  if (shouldUseProfileLabel(article)) {
    return getUnifiedArticleMetricLabel(article);
  }

  return getUnifiedArticleMetricLabel(article);
}

export function getUnifiedArticleActivityTimestamp(
  article: UnifiedArticleMetricItem,
): number {
  const updatedAt = article.content_progress?.updated_at;
  if (typeof updatedAt !== "string" || !updatedAt) {
    return 0;
  }

  const time = Date.parse(updatedAt);
  return Number.isFinite(time) ? time : 0;
}
