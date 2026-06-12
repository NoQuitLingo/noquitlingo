export const READING_REVIEW_PANEL_Z_INDEX = 70;
export const READING_LOOKUP_PANEL_Z_INDEX = 80;
export const WORD_INSPECTOR_Z_INDEX = 90;

export const READING_REVIEW_PANEL_Z_CLASS = "z-[70]";
export const READING_LOOKUP_PANEL_Z_CLASS = "z-[80]";
export const READING_LOOKUP_BACKDROP_Z_CLASS = "z-[79]";
export const WORD_INSPECTOR_Z_CLASS = "z-[90]";
export const READING_REVIEW_SIDEBAR_Z_INDEX = READING_REVIEW_PANEL_Z_INDEX;
export const READING_REVIEW_SIDEBAR_Z_CLASS = READING_REVIEW_PANEL_Z_CLASS;

export const getReadingReviewSessionArticleId = <T extends { id?: string | null }>(
  article: T | null | undefined,
): string | null => {
  const articleId = article?.id?.trim();
  return articleId ? articleId : null;
};
