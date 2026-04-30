import { parseResumeLocator } from "@lumoralingo/shared";

export function getWebResumeSentenceIndex(
  metadata?: Record<string, unknown> | null,
): number | null {
  const locator = parseResumeLocator(metadata);
  return locator?.kind === "sentence" ? locator.sentenceIndex : null;
}
