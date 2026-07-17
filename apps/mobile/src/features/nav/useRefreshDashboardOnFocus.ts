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
        void refetch();
      });

      return () => refreshTask.cancel();
    }, [enabled, onFocus, refetch]),
  );
}
