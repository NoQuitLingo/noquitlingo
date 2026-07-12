import {
  DEFAULT_LEARNING_LANGUAGE,
  getReadingVocabularyHighlightOptions,
} from "@lumoralingo/shared";

/**
 * Reading Mode Constants
 */

// Number of sentences to load at a time for progressive loading
export const BATCH_SIZE = 20;

// Vocabulary highlighting options
export const HIGHLIGHT_OPTIONS = [
  ...getReadingVocabularyHighlightOptions(DEFAULT_LEARNING_LANGUAGE),
];
