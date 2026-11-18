import casefold from "./lexicalCasefold.json";

/** Generated provenance; NFKC/lowercase parity still needs runtime qualification. */
export const lexicalIdentityUnicodeVersion = casefold.unicodeVersion;

/** Matches app/services/learning/lexical_item.py; lowercasing alone is not
 * Unicode casefold (ß, final sigma and Cherokee have different identities). */
export function canonicalizeLexicalText(value: string): string {
  const normalized = value
    .normalize("NFKC")
    .replace(/[‘’]/g, "'")
    .replace(
      /[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/gu,
      " ",
    )
    .replace(/^ +| +$/g, "");
  const folds: Record<string, string> = casefold.mappings;
  return [...normalized]
    .map((character) => folds[character] ?? character.toLowerCase())
    .join("");
}
