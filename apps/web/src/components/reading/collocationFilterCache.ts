import type { Collocation } from "../content/types";
import {
  filterCollocationsByLevel,
  type CollocationDisplayLevel,
} from "../content/shared/collocationDifficulty";

type RawReadingCollocation = Omit<Collocation, "key_word"> & {
  key_word?: string;
};

interface CacheEntry {
  raw: RawReadingCollocation[];
  level: CollocationDisplayLevel;
  filtered: Collocation[];
}

export interface CollocationFilterCache {
  get: (
    sentence: string,
    raw: RawReadingCollocation[],
    level: CollocationDisplayLevel,
  ) => Collocation[];
  clear: () => void;
}

const normalizeRawCollocations = (
  collocations: RawReadingCollocation[],
): Collocation[] =>
  collocations.map((item) => ({
    reasoning: item.reasoning,
    text: item.text,
    key_word: item.key_word || "",
    start_word_idx: item.start_word_idx,
    end_word_idx: item.end_word_idx,
    difficulty: item.difficulty,
    confidence: item.confidence,
  }));

export function createCollocationFilterCache(): CollocationFilterCache {
  const cache = new Map<string, CacheEntry>();

  return {
    get(sentence, raw, level) {
      const entry = cache.get(sentence);
      if (entry && entry.raw === raw && entry.level === level) {
        return entry.filtered;
      }

      const filtered = filterCollocationsByLevel(
        normalizeRawCollocations(raw),
        level,
      );
      cache.set(sentence, { raw, level, filtered });
      return filtered;
    },
    clear() {
      cache.clear();
    },
  };
}
