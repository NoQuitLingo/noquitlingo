import { useMemo } from "react";
import {
  buildEffectiveHighlightSets,
  useLocalHighlights,
  type EffectiveHighlightSets,
} from "@lumoralingo/shared";

/** All routes observe the same scoped business owner, including mastery edits
 * committed while this view is mounted. No second localStorage snapshot. */
export function useHighlightState(): EffectiveHighlightSets {
  const { data } = useLocalHighlights();
  return useMemo(
    () =>
      buildEffectiveHighlightSets(
        data ?? {
          schema_version: 2,
          revision: "v2:empty",
          generated_at: new Date(0).toISOString(),
          wordbook: { words: [], phrases: [] },
          unfamiliar: { words: [], phrases: [] },
          mastered: { words: [], phrases: [] },
        },
      ),
    [data],
  );
}
