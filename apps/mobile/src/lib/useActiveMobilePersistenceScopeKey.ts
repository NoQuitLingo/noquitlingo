import { useEffect, useState } from "react";
import { useSegments } from "expo-router";
import { useCurrentUser } from "@lumoralingo/store";
import { getActiveMobilePersistenceScope } from "./persistenceScope";

export function useActiveMobilePersistenceScopeKey() {
  const currentUser = useCurrentUser();
  const segments = useSegments();
  const segmentKey = segments.join("/");
  const [scopeKey, setScopeKey] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setScopeKey(null);

    void (async () => {
      const scope = await getActiveMobilePersistenceScope();
      if (!cancelled) {
        setScopeKey(scope.scopeId);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentUser?.email, currentUser?.id, segmentKey]);

  return scopeKey;
}
