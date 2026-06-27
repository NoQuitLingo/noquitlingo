export { mergeLookupItemsIntoStudyHighlights } from "@lumoralingo/shared";

export function applyLookupToStudyHighlights(
  text: string,
  wordSet: Set<string>,
  phraseSet: Set<string>,
) {
  const normalized = text.toLowerCase().trim();
  if (!normalized) {
    return {
      wordSet,
      phraseSet,
    };
  }

  if (normalized.includes(" ")) {
    const nextPhraseSet = new Set(phraseSet);
    nextPhraseSet.add(normalized);
    return {
      wordSet,
      phraseSet: nextPhraseSet,
    };
  }

  const nextWordSet = new Set(wordSet);
  nextWordSet.add(normalized);
  return {
    wordSet: nextWordSet,
    phraseSet,
  };
}
