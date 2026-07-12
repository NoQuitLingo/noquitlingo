export const DEFAULT_LEARNING_LANGUAGE = "en";

export interface VocabularyHighlightOption {
  label: string;
  value: string;
  range?: [number, number];
}

export interface LearningLanguageProfile {
  code: string;
  label: string;
  vocabularyHighlightOptions: readonly VocabularyHighlightOption[];
  readingVocabularyHighlightOptions: readonly VocabularyHighlightOption[];
}

const LANGUAGE_PROFILES: Record<string, LearningLanguageProfile> = {
  en: {
    code: "en",
    label: "English",
    vocabularyHighlightOptions: [],
    readingVocabularyHighlightOptions: [],
  },
};

export function normalizeLearningLanguage(language?: string | null): string {
  const normalized = String(language || DEFAULT_LEARNING_LANGUAGE)
    .trim()
    .replace(/_/g, "-")
    .toLowerCase();
  return normalized || DEFAULT_LEARNING_LANGUAGE;
}

export function getLearningLanguageProfile(
  language?: string | null,
): LearningLanguageProfile {
  const normalized = normalizeLearningLanguage(language);
  const baseLanguage = normalized.split("-")[0];
  return (
    LANGUAGE_PROFILES[normalized] ||
    LANGUAGE_PROFILES[baseLanguage] || {
      code: normalized,
      label: normalized,
      vocabularyHighlightOptions: [],
      readingVocabularyHighlightOptions: [],
    }
  );
}

export function getReadingVocabularyHighlightOptions(
  language?: string | null,
): readonly VocabularyHighlightOption[] {
  return getLearningLanguageProfile(language).readingVocabularyHighlightOptions;
}

export function getVocabularyHighlightOptions(
  language?: string | null,
): readonly VocabularyHighlightOption[] {
  return getLearningLanguageProfile(language).vocabularyHighlightOptions;
}
