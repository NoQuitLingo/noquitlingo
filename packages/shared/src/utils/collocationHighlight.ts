export type CollocationDisplayLevel = "basic" | "core" | "full";

export interface CollocationLike {
  difficulty?: 1 | 2 | 3;
}

export function resolveDifficulty(item: CollocationLike): 1 | 2 | 3 {
  const value = item?.difficulty;
  if (value === 1 || value === 2 || value === 3) return value;
  return 2;
}

export function filterCollocationsByLevel<T extends CollocationLike>(
  collocations: T[],
  level: CollocationDisplayLevel,
): T[] {
  if (!collocations?.length) return collocations;
  const minDifficulty = level === "basic" ? 3 : level === "core" ? 2 : 1;
  return collocations.filter(
    (item) => resolveDifficulty(item) >= minDifficulty,
  );
}

export function createCollocationLevelFilter<T extends CollocationLike>(
  level: CollocationDisplayLevel,
): (collocations: T[] | undefined) => T[] | undefined {
  const cache = new WeakMap<T[], T[]>();

  return (collocations) => {
    if (!collocations?.length || level === "full") {
      return collocations;
    }

    const cached = cache.get(collocations);
    if (cached) {
      return cached;
    }

    const filtered = filterCollocationsByLevel(collocations, level);
    cache.set(collocations, filtered);
    return filtered;
  };
}

export function normalizePhrase(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^[^a-zA-Z']+|[^a-zA-Z']+$/g, "");
}

export interface NormalizedStudyHighlights {
  studyWordSet: Set<string>;
  studyPhraseSet: Set<string>;
  studyHighlightMap: Record<string, boolean>;
}

export interface StudyHighlightLookupItemLike {
  kind?: "word" | "phrase" | string | null;
  text?: string | null;
}

export function normalizeStudyHighlights(
  rawHighlights?: unknown,
): NormalizedStudyHighlights {
  const studyWordSet = new Set<string>();
  const studyPhraseSet = new Set<string>();
  const studyHighlightMap: Record<string, boolean> = {};

  const pushValue = (value: string) => {
    const normalized = normalizePhrase(value);
    if (!normalized) return;
    studyHighlightMap[normalized] = true;
    if (normalized.includes(" ")) {
      studyPhraseSet.add(normalized);
    } else {
      studyWordSet.add(normalized);
    }
  };

  if (Array.isArray(rawHighlights)) {
    rawHighlights.forEach((value) => {
      if (typeof value === "string") pushValue(value);
    });
  } else if (rawHighlights && typeof rawHighlights === "object") {
    Object.entries(rawHighlights as Record<string, unknown>).forEach(
      ([key, enabled]) => {
        if (enabled) pushValue(key);
      },
    );
  }

  return { studyWordSet, studyPhraseSet, studyHighlightMap };
}

export function mergeLookupItemsIntoStudyHighlights(
  lookupItems: StudyHighlightLookupItemLike[],
  wordSet: Set<string>,
  phraseSet: Set<string>,
) {
  let nextWordSet = wordSet;
  let nextPhraseSet = phraseSet;

  lookupItems.forEach((item) => {
    const normalized = normalizePhrase(item.text || "");
    if (!normalized) return;

    if (item.kind === "phrase" || normalized.includes(" ")) {
      if (!nextPhraseSet.has(normalized)) {
        if (nextPhraseSet === phraseSet) {
          nextPhraseSet = new Set(phraseSet);
        }
        nextPhraseSet.add(normalized);
      }
      return;
    }

    if (!nextWordSet.has(normalized)) {
      if (nextWordSet === wordSet) {
        nextWordSet = new Set(wordSet);
      }
      nextWordSet.add(normalized);
    }
  });

  return {
    wordSet: nextWordSet,
    phraseSet: nextPhraseSet,
  };
}
