import { useCallback, useRef } from "react";
import { InteractionManager } from "react-native";
import { useFocusEffect } from "expo-router";

type UseRefreshDashboardOnFocusOptions = {
  enabled: boolean;
  refetch: () => unknown | Promise<unknown>;
  onFocus?: () => unknown;
};

export function useRefreshDashboardOnFocus({
  enabled,
  refetch,
  onFocus,
}: UseRefreshDashboardOnFocusOptions) {
  const hasFocusedOnceRef = useRef(false);

  useFocusEffect(
    useCallback(() => {
      if (!enabled) {
        hasFocusedOnceRef.current = false;
        return;
      }

      onFocus?.();

      if (!hasFocusedOnceRef.current) {
        hasFocusedOnceRef.current = true;
        return;
      }

      const refreshTask = InteractionManager.runAfterInteractions(() => {
        // A focus read has no awaiting UI caller and may retire on account
        // withdrawal. Keep it quiet; explicit Retry actions own feedback.
        void (async () => {
          await refetch();
        })().catch(() => undefined);
      });

      return () => refreshTask.cancel();
    }, [enabled, onFocus, refetch]),
  );
}
