import {
  DEFAULT_LEARNING_LANGUAGE,
  isLearningLanguage,
  resolveLanguageContext,
  type LanguageContext,
} from "@lumoralingo/language-core";
export { DEFAULT_LEARNING_LANGUAGE };

export { materialLanguage } from "@lumoralingo/language-core";

/** Only absent/undetermined material can use the learner's default. */
export function resolveTeachingLanguage(
  contentLanguage?: string | null,
  defaultLanguage: string | null = DEFAULT_LEARNING_LANGUAGE,
): LanguageContext {
  const context = resolveLanguageContext({
    contentLanguage,
    defaultLanguage: isLearningLanguage(defaultLanguage)
      ? defaultLanguage
      : undefined,
  });
  if (
    context.contentLanguage === "und" &&
    !isLearningLanguage(defaultLanguage)
  ) {
    return {
      contentLanguage: "und",
      learningLanguage: null,
      reason: "unsupported_language",
    };
  }
  return context;
}

export interface VocabularyHighlightOption {
  label: string;
  value: string;
  range?: [number, number];
}

export interface LearningLanguageProfile {
  code: string;
  vocabularyHighlightOptions: readonly VocabularyHighlightOption[];
  readingVocabularyHighlightOptions: readonly VocabularyHighlightOption[];
}

const LANGUAGE_PROFILES: Record<string, LearningLanguageProfile> = {
  en: {
    code: "en",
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
  const profile = resolveLanguageContext({
    contentLanguage: normalized,
  }).learningLanguage;
  return (
    LANGUAGE_PROFILES[normalized] ||
    (profile && LANGUAGE_PROFILES[profile]) || {
      code: normalized,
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
