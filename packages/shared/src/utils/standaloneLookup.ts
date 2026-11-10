/** Standalone entry contract; this is deliberately independent of Reading scenes. */
export const STANDALONE_LOOKUP_MAX_CHARACTERS = 2_000;
export const STANDALONE_DICTIONARY_MAX_WORDS = 6;
export type StandaloneLookupMode = "dictionary" | "explain";
export type StandaloneLookupInput =
  | { ok: true; text: string; mode: StandaloneLookupMode }
  | { ok: false; code: "empty" | "too-long" };

/** Dictionary entries can cover short phrases, not only individual words. */
export function shouldLookupStandaloneDictionaries(input: string): boolean {
  const text = input.trim();
  return (
    text.length > 0 &&
    text.split(/\s+/u, STANDALONE_DICTIONARY_MAX_WORDS + 1).length <=
      STANDALONE_DICTIONARY_MAX_WORDS
  );
}

export function prepareStandaloneLookup(input: string): StandaloneLookupInput {
  // Count Unicode scalar values like Python's len, not UTF-16 code units.
  // Validate before normalization so oversized selections are never clipped.
  if (Array.from(input).length > STANDALONE_LOOKUP_MAX_CHARACTERS)
    return { ok: false, code: "too-long" };
  const text = input.trim().replace(/\s+/gu, " ");
  if (!text) return { ok: false, code: "empty" };
  return {
    ok: true,
    text,
    mode: text.includes(" ") ? "explain" : "dictionary",
  };
}
