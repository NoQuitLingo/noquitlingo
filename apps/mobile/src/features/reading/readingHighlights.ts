export interface BuildVisibleReadingHighlightSetInput {
  activeWordbookHighlights: Set<string>;
  highlightSet?: Record<string, number>;
  minRank: number;
  maxRank: number;
  suppressedLookupTexts: Set<string>;
}

const normalizeReadingHighlightText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

export const addSuppressedReadingHighlight = (
  current: string[],
  value: string,
) => {
  const normalized = normalizeReadingHighlightText(value);
  if (!normalized || current.includes(normalized)) {
    return current;
  }
  return [...current, normalized];
};

/** Release only the confirmed inverse's local suppression, not other targets. */
export const removeSuppressedReadingHighlight = (
  current: string[],
  value: string,
) => {
  const normalized = normalizeReadingHighlightText(value);
  if (!normalized || !current.includes(normalized)) return current;
  return current.filter((text) => text !== normalized);
};

export const removeMasteredReadingText = (
  current: Set<string>,
  value: string,
) => {
  const normalized = normalizeReadingHighlightText(value);
  if (!normalized || !current.has(normalized)) return current;
  const next = new Set(current);
  next.delete(normalized);
  return next;
};

export const buildVisibleReadingHighlightSet = ({
  activeWordbookHighlights,
  highlightSet,
  minRank,
  maxRank,
  suppressedLookupTexts,
}: BuildVisibleReadingHighlightSetInput) => {
  const suppressed = new Set(
    Array.from(suppressedLookupTexts).map(normalizeReadingHighlightText),
  );
  const next = new Set<string>();

  activeWordbookHighlights.forEach((word) => {
    const normalized = normalizeReadingHighlightText(word);
    if (normalized && !suppressed.has(normalized)) {
      next.add(word);
    }
  });

  Object.entries(highlightSet || {}).forEach(([word, rank]) => {
    const normalized = normalizeReadingHighlightText(word);
    if (
      normalized &&
      !suppressed.has(normalized) &&
      typeof rank === "number" &&
      rank >= minRank &&
      rank < maxRank
    ) {
      next.add(word);
    }
  });

  return next;
};
