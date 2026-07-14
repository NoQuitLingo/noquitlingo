import type { HighlightStateResponse } from "@lumoralingo/api";

import { canonicalizeWordbookEntry } from "./wordbookMatcher";

const toCanonicalSet = (values: string[] = []): Set<string> =>
  new Set(
    values
      .map(canonicalizeWordbookEntry)
      .filter((value) => value.length >= 2),
  );

export interface EffectiveHighlightSets {
  studyWordSet: Set<string>;
  studyPhraseSet: Set<string>;
  wordbookWordSet: Set<string>;
  wordbookPhraseSet: Set<string>;
  masteredWordSet: Set<string>;
  masteredPhraseSet: Set<string>;
}

export function buildEffectiveHighlightSets(
  snapshot: HighlightStateResponse,
): EffectiveHighlightSets {
  const masteredWordSet = toCanonicalSet(snapshot.mastered.words);
  const masteredPhraseSet = toCanonicalSet(snapshot.mastered.phrases);
  const studyWordSet = toCanonicalSet(snapshot.unfamiliar.words);
  const studyPhraseSet = toCanonicalSet(snapshot.unfamiliar.phrases);
  const wordbookWordSet = toCanonicalSet(snapshot.wordbook.words);
  const wordbookPhraseSet = toCanonicalSet(snapshot.wordbook.phrases);

  masteredWordSet.forEach((word) => {
    studyWordSet.delete(word);
    wordbookWordSet.delete(word);
  });
  masteredPhraseSet.forEach((phrase) => {
    studyPhraseSet.delete(phrase);
    wordbookPhraseSet.delete(phrase);
  });
  studyWordSet.forEach((word) => wordbookWordSet.delete(word));
  studyPhraseSet.forEach((phrase) => wordbookPhraseSet.delete(phrase));

  return {
    studyWordSet,
    studyPhraseSet,
    wordbookWordSet,
    wordbookPhraseSet,
    masteredWordSet,
    masteredPhraseSet,
  };
}
