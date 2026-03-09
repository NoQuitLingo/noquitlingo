export interface SentenceStudyAnalyticsContext {
  source_type: string;
  content_id?: string;
}

export function buildSentenceStudyAnalyticsContext(
  sourceId?: string,
): SentenceStudyAnalyticsContext {
  const normalizedSourceId = sourceId?.trim();
  if (!normalizedSourceId) {
    return {
      source_type: "epub",
      content_id: undefined,
    };
  }

  return {
    source_type: normalizedSourceId.split(":", 1)[0] || "epub",
    content_id: normalizedSourceId,
  };
}
