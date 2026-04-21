import type { ArticleDetail } from "@lumoralingo/shared";

export const getResumeSentenceIndex = (
  article?: ArticleDetail | null,
): number | null => {
  const rawValue = article?.metadata?.resume_sentence_index;
  if (typeof rawValue !== "number" || !Number.isFinite(rawValue)) {
    return null;
  }

  const normalized = Math.floor(rawValue);
  return normalized >= 0 ? normalized : null;
};

export const buildJumpToSentenceScript = (sentenceIndex: number): string =>
  `window.jumpToSentence && window.jumpToSentence(${Math.max(0, Math.floor(sentenceIndex))}); true;`;
