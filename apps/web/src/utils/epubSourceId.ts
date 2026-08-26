const EPUB_UNIT_MODEL_SUFFIX = /@u[1-9]\d*$/;

export const parseEpubItemIdFromSourceId = (
  sourceId: string,
): string | null => {
  const trimmed = sourceId.trim();
  if (!trimmed.startsWith("epub:")) return null;
  const segments = trimmed.split(":");
  if (segments.length < 3) return null;
  const itemId = segments[1]?.trim();
  if (!itemId) return null;
  return itemId.replace(EPUB_UNIT_MODEL_SUFFIX, "") || null;
};
