import { useMemo } from "react";
import {
  DEFAULT_LEARNING_LANGUAGE,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import {
  buildEffectiveHighlightSets,
  useLocalHighlights,
  type EffectiveHighlightSets,
} from "@lumoralingo/shared";

/** All routes observe the same scoped business owner, including mastery edits
 * committed while this view is mounted. No second localStorage snapshot. */
export function useHighlightState(
  learningLanguage: LearningLanguage | null = DEFAULT_LEARNING_LANGUAGE,
): EffectiveHighlightSets {
  const { data } = useLocalHighlights(learningLanguage);
  return useMemo(
    () =>
      buildEffectiveHighlightSets(
        data && data.learning_language === learningLanguage
          ? data
          : {
              schema_version: 3,
              learning_language: learningLanguage ?? DEFAULT_LEARNING_LANGUAGE,
              revision: "v3:empty",
              generated_at: new Date(0).toISOString(),
              wordbook: { words: [], phrases: [] },
              unfamiliar: { words: [], phrases: [] },
              mastered: { words: [], phrases: [] },
            },
      ),
    [data, learningLanguage],
  );
}
