import { describe, expect, it } from "vitest";

import {
  DEFAULT_LEARNING_LANGUAGE,
  getLearningLanguageProfile,
  getVocabularyHighlightOptions,
  normalizeLearningLanguage,
} from "./learningLanguage";

describe("learning language profiles", () => {
  it("does not expose built-in vocabulary lists", () => {
    expect(getVocabularyHighlightOptions()).toEqual([]);
  });

  it("normalizes language tags and exposes an empty extension profile", () => {
    expect(normalizeLearningLanguage()).toBe(DEFAULT_LEARNING_LANGUAGE);
    expect(normalizeLearningLanguage(" PT_BR ")).toBe("pt-br");
    expect(getLearningLanguageProfile("es")).toMatchObject({
      code: "es",
      vocabularyHighlightOptions: [],
    });
  });
});
