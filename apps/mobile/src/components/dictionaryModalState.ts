interface DictionaryModalResetTokenInput {
  visible: boolean;
  selectedWord: string | null;
  currentSentenceContext: string | null;
}

export const getDictionaryModalResetToken = (
  input: DictionaryModalResetTokenInput,
): string => {
  const normalizedWord = (input.selectedWord || "").trim().toLowerCase();
  const normalizedContext = (input.currentSentenceContext || "")
    .trim()
    .replace(/\s+/g, " ");

  return [input.visible ? "open" : "closed", normalizedWord, normalizedContext]
    .filter(Boolean)
    .join("::");
};
