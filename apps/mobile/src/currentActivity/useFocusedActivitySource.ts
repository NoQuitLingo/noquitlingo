import { useCallback } from "react";
import { useFocusEffect } from "expo-router";
import {
  removeActivitySource,
  upsertActivitySource,
  type ActivitySourceInput,
} from "@lumoralingo/shared/current-activity";

export function useFocusedActivitySource(
  ownerId: string,
  input: ActivitySourceInput,
): void {
  useFocusEffect(
    useCallback(() => {
      try {
        if (input) upsertActivitySource(ownerId, input);
        else removeActivitySource(ownerId);
      } catch {
        // Activity observation must never break the screen.
      }
      return () => {
        try {
          removeActivitySource(ownerId);
        } catch {
          // Focus cleanup is best-effort.
        }
      };
    }, [input, ownerId]),
  );
}

export default useFocusedActivitySource;
