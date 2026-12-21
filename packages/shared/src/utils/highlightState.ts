import type { HighlightStateResponse } from "@lumoralingo/api";

import {
  canonicalizeText,
  isLearningLanguage,
  type LearningLanguage,
} from "@lumoralingo/language-core";

export interface EffectiveHighlightSets {
  learningLanguage?: LearningLanguage;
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
  const language = snapshot.learning_language;
  if (snapshot.schema_version !== 3 || !isLearningLanguage(language))
    throw new Error("invalid_highlight_state");
  const toCanonicalSet = (values: string[]) =>
    new Set(
      values.map((value) => canonicalizeText(value, language)).filter(Boolean),
    );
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
    learningLanguage: language,
    studyWordSet,
    studyPhraseSet,
    wordbookWordSet,
    wordbookPhraseSet,
    masteredWordSet,
    masteredPhraseSet,
  };
}
