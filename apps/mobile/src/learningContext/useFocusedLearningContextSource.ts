import { useCallback } from "react";
import { useFocusEffect } from "expo-router";
import {
  removeLearningContextSource,
  upsertLearningContextSource,
  type LearningContextSourceInput,
} from "@lumoralingo/shared";

export function useFocusedLearningContextSource(
  ownerId: string,
  input: LearningContextSourceInput,
): void {
  useFocusEffect(
    useCallback(() => {
      try {
        if (input) {
          upsertLearningContextSource(ownerId, input);
        } else {
          removeLearningContextSource(ownerId);
        }
      } catch {
        // LearningContext is observational and must never break the screen.
      }

      return () => {
        try {
          removeLearningContextSource(ownerId);
        } catch {
          // Focus cleanup is best-effort for the same reason.
        }
      };
    }, [input, ownerId]),
  );
}

export default useFocusedLearningContextSource;
