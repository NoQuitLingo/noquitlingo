const EMPTY_KNOWN_LOOKUP_WORDS: ReadonlySet<string> = new Set();
const knownLookupSnapshots = new WeakMap<
  ReadonlySet<string>,
  ReadonlySet<string>
>();

// Late lookup intentionally preserves punctuation and apostrophes. Token
// decoration has a different aliasing contract; do not reuse its normalization.
export const normalizeNativeLookupText = (value: string): string =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

/** Known-word sets are immutable snapshots, shared by virtualized paragraphs. */
export function getNormalizedKnownLookupWords(
  knownWords: ReadonlySet<string> | undefined,
): ReadonlySet<string> {
  if (!knownWords) return EMPTY_KNOWN_LOOKUP_WORDS;
  const cached = knownLookupSnapshots.get(knownWords);
  if (cached) return cached;

  const normalized = new Set<string>();
  knownWords.forEach((entry) => {
    const text = normalizeNativeLookupText(String(entry || ""));
    if (text) normalized.add(text);
  });
  knownLookupSnapshots.set(knownWords, normalized);
  return normalized;
}
