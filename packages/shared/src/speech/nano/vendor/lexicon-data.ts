// Adapted from @titan-design/speech-g2p 0.2.0 (MIT), Misaki 0.9.4 (Apache-2.0).
// Bundled data is supplied by the platform adapter; no Node filesystem or crypto.
export type LexiconEntry = string | Record<string, string | null>;
export type LexiconDict = Record<string, LexiconEntry>;
export interface LexiconData {
  golds: LexiconDict;
  silvers: LexiconDict;
}

/** Misaki's grow_dictionary: add the other casing without replacing source entries. */
export function growDictionary(data: LexiconDict): LexiconDict {
  const grown: LexiconDict = {};
  for (const [key, value] of Object.entries(data)) {
    if ([...key].length < 2) continue;
    const lower = key.toLowerCase();
    const [first = "", ...rest] = [...key];
    const capitalized = first.toUpperCase() + rest.join("").toLowerCase();
    if (key === lower) {
      if (key !== capitalized) grown[capitalized] = value;
    } else if (key === lower[0]!.toUpperCase() + lower.slice(1)) {
      grown[lower] = value;
    }
  }
  return { ...grown, ...data };
}
