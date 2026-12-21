import { materialLanguage } from "@lumoralingo/language-core";

export interface SentenceStudyCapabilities {
  supports_sentence_study?: boolean | null;
}

export interface SentenceStudyArticleLike {
  sentence_count?: number | null;
  capabilities?: SentenceStudyCapabilities | null;
  last_studied_at?: string | null;
  study_progress?: {
    current_index?: number | null;
    total?: number | null;
    studied_count?: number | null;
    clear_count?: number | null;
    unclear_count?: number | null;
  } | null;
}

export interface SentenceStudyBlockLike {
  type?: string | null;
  sentences?: string[] | null;
}

export interface SentenceStudyBundleLike {
  sentence_count?: number | null;
  sentences?: Array<string | { text?: string | null }> | null;
  blocks?: SentenceStudyBlockLike[] | null;
  capabilities?: SentenceStudyCapabilities | null;
  metadata?: {
    capabilities?: SentenceStudyCapabilities | null;
  } | null;
}

export interface SentenceStudySourceDetailLike {
  loading?: boolean | null;
  hasSentenceStudyUnits?: boolean | null;
}

export interface ReadingProgressArticleLike {
  content_progress?: {
    current_index?: number | null;
    total?: number | null;
    updated_at?: string | null;
  } | null;
}

export function getSentenceStudySentenceCount(
  content: SentenceStudyBundleLike,
): number {
  const explicitCount = Number(content.sentence_count ?? 0);
  if (Number.isFinite(explicitCount) && explicitCount > 0) {
    return explicitCount;
  }

  if (Array.isArray(content.sentences) && content.sentences.length > 0) {
    return content.sentences.filter((sentence) => {
      const text = typeof sentence === "string" ? sentence : sentence?.text;
      return typeof text === "string" && text.trim().length > 0;
    }).length;
  }

  if (Array.isArray(content.blocks) && content.blocks.length > 0) {
    return content.blocks.reduce((count, block) => {
      if (block.type !== "paragraph" || !Array.isArray(block.sentences)) {
        return count;
      }
      return (
        count +
        block.sentences.filter(
          (sentence) =>
            typeof sentence === "string" && sentence.trim().length > 0,
        ).length
      );
    }, 0);
  }

  return 0;
}

export function isSentenceStudyCapableArticle(
  article: SentenceStudyArticleLike,
): boolean {
  if (
    !materialLanguage(article).learningLanguage ||
    article.capabilities?.supports_sentence_study === false
  ) {
    return false;
  }
  return Number(article.sentence_count ?? 0) > 0;
}

export function isSentenceStudyCapableBundle(
  bundle: SentenceStudyBundleLike,
): boolean {
  const capabilities = bundle.metadata?.capabilities ?? bundle.capabilities;
  if (
    !materialLanguage(bundle.metadata).learningLanguage ||
    capabilities?.supports_sentence_study === false
  ) {
    return false;
  }
  return getSentenceStudySentenceCount(bundle) > 0;
}

function hasSentenceStudyActivity(article: SentenceStudyArticleLike): boolean {
  if (
    typeof article.last_studied_at === "string" &&
    article.last_studied_at.trim().length > 0
  ) {
    return true;
  }

  const progress = article.study_progress;
  return [
    progress?.current_index,
    progress?.studied_count,
    progress?.clear_count,
    progress?.unclear_count,
  ].some((value) => Number(value ?? 0) > 0);
}

function isSentenceStudyComplete(article: SentenceStudyArticleLike): boolean {
  const progress = article.study_progress;
  const total = Number(progress?.total ?? 0);
  if (!Number.isFinite(total) || total <= 0) return false;

  const currentIndex = Number(progress?.current_index ?? 0);
  const studiedCount = Number(progress?.studied_count ?? 0);
  return (
    (Number.isFinite(currentIndex) && currentIndex >= total) ||
    (Number.isFinite(studiedCount) && studiedCount >= total)
  );
}

function getLastStudiedTimestamp(article: SentenceStudyArticleLike): number {
  if (typeof article.last_studied_at !== "string") return -Infinity;
  const timestamp = Date.parse(article.last_studied_at);
  return Number.isFinite(timestamp) ? timestamp : -Infinity;
}

export function selectReadingResumeSourceId<
  T extends ReadingProgressArticleLike & { source_id?: string | null },
>(units: T[]): string | null {
  let resumeUnit: T | null = null;
  let resumeTimestamp = -Infinity;

  for (const unit of units) {
    const progress = unit.content_progress;
    const currentIndex = Number(progress?.current_index ?? 0);
    const total = Number(progress?.total ?? 0);
    const hasProgress = Number.isFinite(currentIndex) && currentIndex > 0;
    const isComplete =
      Number.isFinite(total) && total > 0 && currentIndex >= total;
    if (!unit.source_id || !hasProgress || isComplete) continue;

    const parsedTimestamp =
      typeof progress?.updated_at === "string"
        ? Date.parse(progress.updated_at)
        : NaN;
    const unitTimestamp = Number.isFinite(parsedTimestamp)
      ? parsedTimestamp
      : -Infinity;
    if (!resumeUnit || unitTimestamp > resumeTimestamp) {
      resumeUnit = unit;
      resumeTimestamp = unitTimestamp;
    }
  }

  return resumeUnit?.source_id ?? null;
}

export function selectSentenceStudyResumeSourceId<
  T extends SentenceStudyArticleLike & { source_id?: string | null },
>(units: T[]): string | null {
  let resumeUnit: T | null = null;
  let resumeTimestamp = -Infinity;

  for (const unit of units) {
    if (
      !unit.source_id ||
      !isSentenceStudyCapableArticle(unit) ||
      !hasSentenceStudyActivity(unit) ||
      isSentenceStudyComplete(unit)
    ) {
      continue;
    }

    const unitTimestamp = getLastStudiedTimestamp(unit);
    if (!resumeUnit || unitTimestamp > resumeTimestamp) {
      resumeUnit = unit;
      resumeTimestamp = unitTimestamp;
    }
  }

  return resumeUnit?.source_id ?? null;
}

export function hasSentenceStudyCapableUnits<
  T extends SentenceStudyArticleLike,
>(units: T[]): boolean {
  return units.some(isSentenceStudyCapableArticle);
}

export function canOpenSentenceStudySourceMode(
  detail?: SentenceStudySourceDetailLike | null,
): boolean {
  return detail?.loading === false && detail.hasSentenceStudyUnits === true;
}
