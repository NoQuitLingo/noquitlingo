import { canonicalizeWordbookEntry } from "@lumoralingo/shared";

export {
  canonicalizeWordbookEntry,
  extractCustomWordbookHighlights,
  extractCustomWordbookPhraseHighlights,
  toCustomWordbookSet,
  WordbookMatcher,
} from "@lumoralingo/shared";

export const parseCustomWordbookText = (text: string): string[] => {
  return Array.from(
    new Set(
      text
        .split(/[\n\r,;\t]+/)
        .map(canonicalizeWordbookEntry)
        .filter((entry) => entry.length >= 2),
    ),
  );
};
