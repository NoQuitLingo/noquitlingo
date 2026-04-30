import { getEpubUnitMetricLabel } from "@lumoralingo/shared";

type ArticleProgress = {
  studied_count?: number | null;
  current_index?: number | null;
  total?: number | null;
};

export type UnifiedArticleMetricItem = {
  content_profile?: string | null;
  sentence_count?: number | null;
  word_count?: number | null;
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
  const studiedCount = article.study_progress?.studied_count || 0;
  const readingCount = article.reading_progress?.current_index || 0;
  const progressCount = Math.max(studiedCount, readingCount);
  const progressTotal =
    article.study_progress?.total || article.reading_progress?.total;

  if (progressCount > 0 && progressTotal) {
    return `${progressCount}/${progressTotal} progress`;
  }

  if (shouldUseProfileLabel(article)) {
    return getUnifiedArticleMetricLabel(article);
  }

  if (progressTotal) {
    return `${progressTotal} sentences`;
  }

  return getUnifiedArticleMetricLabel(article);
}
