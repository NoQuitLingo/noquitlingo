import { isSentenceStudyCapableBundle } from "@lumoralingo/shared";

type ReadingArticleLike = {
  id?: string | number;
  source_id?: string;
  metadata?: {
    filename?: string;
    capabilities?: { supports_sentence_study?: boolean };
  };
  capabilities?: { supports_sentence_study?: boolean };
  sentence_count?: number;
  sentences?: unknown[];
  blocks?: unknown[];
};

export function resolveReadingSentenceStudySourceId(
  article: ReadingArticleLike | null | undefined,
  routeId: string | null | undefined,
): string | null {
  if (!article || !isSentenceStudyCapableBundle(article)) {
    return null;
  }

  if (article.source_id) {
    return article.source_id;
  }

  if (routeId?.startsWith("epub:")) {
    return routeId;
  }

  if (article.metadata?.filename && article.id !== undefined) {
    return `epub:${article.metadata.filename}:${article.id}`;
  }

  return null;
}
