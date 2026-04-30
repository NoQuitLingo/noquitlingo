export interface SentenceStudyCapabilities {
  supports_sentence_study?: boolean;
}

export interface SentenceStudyArticleLike {
  sentence_count?: number | null;
  capabilities?: SentenceStudyCapabilities | null;
}

export interface SentenceStudyBlockLike {
  type?: string;
  sentences?: string[];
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
          (sentence) => typeof sentence === "string" && sentence.trim().length > 0,
        ).length
      );
    }, 0);
  }

  return 0;
}

export function isSentenceStudyCapableArticle(
  article: SentenceStudyArticleLike,
): boolean {
  if (article.capabilities?.supports_sentence_study === false) {
    return false;
  }
  return Number(article.sentence_count ?? 0) > 0;
}

export function isSentenceStudyCapableBundle(
  bundle: SentenceStudyBundleLike,
): boolean {
  const capabilities = bundle.metadata?.capabilities ?? bundle.capabilities;
  if (capabilities?.supports_sentence_study === false) {
    return false;
  }
  return getSentenceStudySentenceCount(bundle) > 0;
}

export function selectSentenceStudyResumeSourceId<
  T extends SentenceStudyArticleLike & { source_id?: string | null },
>(units: T[]): string | null {
  const capableUnit = units.find(
    (unit) => Boolean(unit.source_id) && isSentenceStudyCapableArticle(unit),
  );
  return capableUnit?.source_id ?? null;
}

export function hasSentenceStudyCapableUnits<T extends SentenceStudyArticleLike>(
  units: T[],
): boolean {
  return units.some(isSentenceStudyCapableArticle);
}

export function canOpenSentenceStudySourceMode(
  detail?: SentenceStudySourceDetailLike | null,
): boolean {
  return detail?.loading === false && detail.hasSentenceStudyUnits === true;
}
