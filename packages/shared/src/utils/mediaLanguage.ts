import {
  materialLanguage,
  normalizeTag,
  resolveContentLanguage,
  type LearningLanguage,
} from "@noquitlingo/language-core";

/** A selected subtitle can be in a different language from the recording.
 * Retained, untagged tracks use a bounded sample, not the UI language. */
export function subtitleLanguage(
  metadata: unknown,
  segments: readonly { text?: string | null }[] = [],
  accountDefault?: string | null,
) {
  const tagged = materialLanguage(metadata, accountDefault);
  if (tagged.contentLanguage !== "und") return tagged;
  const parent =
    metadata && typeof metadata === "object" && "audio_language" in metadata
      ? metadata.audio_language
      : undefined;
  const snippets = new Set<string>();
  const count = Math.min(64, segments.length);
  for (let i = 0; i < count; i++) {
    const index = Math.floor(
      (i * (segments.length - 1)) / Math.max(1, count - 1),
    );
    snippets.add(segments[index].text?.slice(0, 512).trim() || "");
  }
  const decision = resolveContentLanguage({
    text: [...snippets].join(" "),
    parent: typeof parent === "string" ? normalizeTag(parent) : null,
  });
  return materialLanguage(
    { content_language: decision.contentLanguage },
    accountDefault,
  );
}

export function subtitleLookupSource(
  contentLanguage: string,
  learningLanguage: LearningLanguage,
  revision?: string | null,
) {
  return {
    contentLanguage,
    contentRevision: revision || undefined,
    content_language: contentLanguage,
    learning_language: learningLanguage,
  };
}
