import type { I18nRuntime } from "@lumoralingo/i18n";
import { getEpubUnitMetricLabel } from "@lumoralingo/shared";

type ArticleProgress = {
  anchor?: { kind: "sentence" | "page"; index: number } | null;
  studied_count?: number | null;
  current_index?: number | null;
  total?: number | null;
  updated_at?: string | null;
};

export type ArticleMetricLocalization = Pick<I18nRuntime, "formatter" | "t">;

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
  localization: ArticleMetricLocalization,
): string {
  if (shouldUseProfileLabel(article)) {
    return getEpubUnitMetricLabel(article, localization);
  }

  if (article.sentence_count) {
    return localization.t("reading:library.counts.sentence", {
      count: article.sentence_count,
      formattedCount: localization.formatter.formatNumber(
        article.sentence_count,
      ),
    });
  }

  if (article.word_count) {
    return localization.t("reading:library.counts.word", {
      count: article.word_count,
      formattedCount: localization.formatter.formatNumber(article.word_count),
    });
  }

  return localization.t("reading:library.metrics.readArticle");
}

export function getUnifiedArticleProgressLabel(
  article: UnifiedArticleMetricItem,
  localization: ArticleMetricLocalization,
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
  if (progressCount > 0 && progressTotal) {
    return localization.t("reading:library.counts.progress", {
      current: localization.formatter.formatNumber(progressCount),
      total: localization.formatter.formatNumber(progressTotal),
    });
  }

  if (progressTotal) {
    const countKey =
      progressUnit === "page"
        ? "reading:library.counts.page"
        : "reading:library.counts.sentence";
    return localization.t(countKey, {
      count: progressTotal,
      formattedCount: localization.formatter.formatNumber(progressTotal),
    });
  }

  return getUnifiedArticleMetricLabel(article, localization);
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
