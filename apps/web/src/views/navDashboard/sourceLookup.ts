import type { SourceCard } from "./types";

export const findSourceCardById = (
  sources: SourceCard[],
  sourceId: string | null,
): SourceCard | null => {
  if (!sourceId) return null;

  const exact = sources.find((source) => source.id === sourceId);
  if (exact) return exact;

  const sourceIdParts = sourceId.split(":");
  const rawSourceType = sourceIdParts[0];
  const itemIdParts = sourceIdParts.slice(2);
  const fallbackItemId =
    rawSourceType === "comic"
      ? sourceId.slice("comic:".length)
      : itemIdParts.join(":");

  if (!fallbackItemId) return null;

  return (
    sources.find(
      (source) =>
        source.sourceType === rawSourceType && source.itemId === fallbackItemId,
    ) || null
  );
};
