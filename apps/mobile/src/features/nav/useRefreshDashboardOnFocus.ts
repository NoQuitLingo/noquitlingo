import { useCallback, useRef } from "react";
import { useFocusEffect } from "expo-router";

type UseRefreshDashboardOnFocusOptions = {
  enabled: boolean;
  refetch: () => unknown | Promise<unknown>;
};

export function useRefreshDashboardOnFocus({
  enabled,
  refetch,
}: UseRefreshDashboardOnFocusOptions) {
  const hasFocusedOnceRef = useRef(false);

  useFocusEffect(
    useCallback(() => {
      if (!enabled) {
        hasFocusedOnceRef.current = false;
        return;
      }

      if (!hasFocusedOnceRef.current) {
        hasFocusedOnceRef.current = true;
        return;
      }

      void refetch();
    }, [enabled, refetch]),
  );
}
