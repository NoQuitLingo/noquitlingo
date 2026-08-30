export function composeDictationDraft(
  baseDraft: string,
  transcript: string,
  maxChars: number,
): string {
  const boundedMax = Math.max(0, Math.floor(maxChars));
  const base = baseDraft.slice(0, boundedMax);
  const spoken = transcript.trim();
  if (!spoken || base.length >= boundedMax) return base;
  const separator = base && !/\s$/.test(base) ? " " : "";
  return `${base}${separator}${spoken}`.slice(0, boundedMax);
}
