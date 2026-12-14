/** Only the owning document revision may supply the cached decision. */
export function visualLanguageMetadata(metadata: Record<string, unknown>) {
  if (
    metadata.language_revision !== metadata.document_revision ||
    typeof metadata.content_language !== "string"
  )
    return {};
  return {
    content_language: metadata.content_language,
    language_revision: metadata.language_revision as string,
    ...(typeof metadata.language_source === "string"
      ? { language_source: metadata.language_source }
      : {}),
    ...(typeof metadata.language_rule_version === "number"
      ? { language_rule_version: metadata.language_rule_version }
      : {}),
    ...(typeof metadata.processor_version === "number"
      ? { processor_version: metadata.processor_version }
      : {}),
    ...(typeof metadata.raw_language_tag === "string"
      ? { raw_language_tag: metadata.raw_language_tag }
      : {}),
  };
}
