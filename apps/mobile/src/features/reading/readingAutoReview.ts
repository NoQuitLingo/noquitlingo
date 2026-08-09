export interface LookupReviewPayload {
  source_id: string;
  sentence_index: number;
  sentence_text: string;
  highlighted_items: string[];
  difficulty_type: "vocabulary";
  enrollment_reason: "lookup";
}

const normalizeLookupText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

export const buildLookupReviewPayload = ({
  sourceId,
  sentenceIndex,
  sentence,
  text,
}: {
  sourceId: string;
  sentenceIndex: number;
  sentence: string;
  text: string;
}): LookupReviewPayload | null => {
  const normalizedSourceId = sourceId.trim();
  const normalizedText = normalizeLookupText(text);
  if (!normalizedSourceId || !normalizedText) {
    return null;
  }

  return {
    source_id: normalizedSourceId,
    sentence_index: Number.isFinite(sentenceIndex)
      ? Math.max(0, Math.floor(sentenceIndex))
      : 0,
    sentence_text: sentence || normalizedText,
    highlighted_items: [normalizedText],
    difficulty_type: "vocabulary",
    enrollment_reason: "lookup",
  };
};
