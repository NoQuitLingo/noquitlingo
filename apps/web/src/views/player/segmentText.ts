interface SegmentTextLike {
  text?: string | null;
  sentences?: string[] | null;
}

export function getSegmentSentences(segment: SegmentTextLike): string[] {
  const normalizedSentences = Array.isArray(segment.sentences)
    ? segment.sentences.filter(
        (sentence): sentence is string =>
          typeof sentence === "string" && sentence.trim().length > 0,
      )
    : [];

  if (normalizedSentences.length > 0) {
    return normalizedSentences;
  }

  const fallbackText =
    typeof segment.text === "string" ? segment.text.trim() : "";
  return fallbackText ? [segment.text as string] : [];
}

export function getPrimarySegmentText(segment: SegmentTextLike): string {
  return getSegmentSentences(segment)[0] || "";
}
