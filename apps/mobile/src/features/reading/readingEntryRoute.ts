export const normalizeInitialReadingBookId = (
  value?: string | string[] | null,
) => {
  if (Array.isArray(value)) {
    return value[0] || null;
  }
  return value || null;
};

export const buildReadingArticleRoute = (sourceId: string) =>
  `/reading/${encodeURIComponent(sourceId)}`;
