import { useCallback, useEffect, useRef } from "react";
import { useFocusEffect } from "expo-router";
import {
  removeActivitySource,
  upsertActivitySource,
  type ActivitySourceInput,
} from "@noquitlingo/shared/current-activity";

export function useFocusedActivitySource(
  ownerId: string | null,
  input: ActivitySourceInput,
): void {
  const latestInput = useRef(input);
  const focusedOwner = useRef<string | null>(null);

  // Contribution changes are updates, not focus loss. Removing first would bypass
  // the store's signature dedupe and briefly publish an empty activity context.
  useEffect(() => {
    latestInput.current = input;
    if (ownerId && focusedOwner.current === ownerId) publish(ownerId, input);
  }, [input, ownerId]);

  useFocusEffect(
    useCallback(() => {
      if (!ownerId) return;
      focusedOwner.current = ownerId;
      publish(ownerId, latestInput.current);
      return () => {
        focusedOwner.current = null;
        publish(ownerId, null);
      };
    }, [ownerId]),
  );
}

function publish(ownerId: string, input: ActivitySourceInput): void {
  try {
    if (input) upsertActivitySource(ownerId, input);
    else removeActivitySource(ownerId);
  } catch {
    // Activity observation and cleanup must never break the screen.
  }
}

export default useFocusedActivitySource;
