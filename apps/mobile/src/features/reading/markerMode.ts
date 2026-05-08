import type { UpsertLookupInput } from "./lookupItems";

export const shouldOpenDictionaryForReadingTap = ({
  markerModeEnabled,
  isContentReviewMode,
}: {
  markerModeEnabled: boolean;
  isContentReviewMode: boolean;
}) => isContentReviewMode || !markerModeEnabled;

export const resolveMarkerModeSentenceIndex = (
  rendererSentenceIndex: number | undefined,
  fallback: () => number,
): number => {
  if (
    typeof rendererSentenceIndex === "number" &&
    Number.isFinite(rendererSentenceIndex)
  ) {
    return Math.max(0, Math.floor(rendererSentenceIndex));
  }

  return fallback();
};

const normalizeMarkerText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

export const buildMarkerModeLookupInput = ({
  sourceId,
  sentenceIndex,
  text,
  sentence,
  now = Date.now(),
}: {
  sourceId: string;
  sentenceIndex: number;
  text: string;
  sentence: string;
  now?: number;
}): UpsertLookupInput | null => {
  const normalizedSourceId = sourceId.trim();
  const normalizedText = normalizeMarkerText(text);
  if (!normalizedSourceId || !normalizedText) {
    return null;
  }

  const safeSentenceIndex = Number.isFinite(sentenceIndex)
    ? Math.max(0, Math.floor(sentenceIndex))
    : 0;

  return {
    key: `temp:${normalizedSourceId}:${safeSentenceIndex}:${normalizedText}:${now}`,
    text: normalizedText,
    sentence,
    sentenceIndex: safeSentenceIndex,
    sourceId: normalizedSourceId,
  };
};
