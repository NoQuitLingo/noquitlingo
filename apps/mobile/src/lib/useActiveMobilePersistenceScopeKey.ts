import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useSegments } from "expo-router";
import { useCurrentUser } from "@lumoralingo/store";
import { getActiveMobilePersistenceScope } from "./persistenceScope";
import { getMobileClientCache } from "./mobileClientCache";
import { createCacheScope } from "@lumoralingo/shared/client-cache";

export function useActiveMobilePersistenceScopeKey() {
  const currentUser = useCurrentUser();
  const segments = useSegments();
  const segmentKey = segments.join("/");
  const cache = getMobileClientCache();
  const cacheScope = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getScope(), [cache]),
  );
  const [resolved, setResolved] = useState<{
    cacheScope: string | null;
    scopeKey: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setResolved(null);
    if (!cacheScope) return;

    void (async () => {
      try {
        const scope = await getActiveMobilePersistenceScope();
        if (
          !cancelled &&
          scope.accountId &&
          scope.backendBaseUrl &&
          createCacheScope(scope.backendBaseUrl, scope.accountId) === cacheScope
        ) {
          setResolved({ cacheScope, scopeKey: scope.scopeId });
        }
      } catch {
        // An unavailable/malformed registry must not expose a legacy global scope.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [cacheScope, currentUser?.email, currentUser?.id, segmentKey]);

  return resolved?.cacheScope === cacheScope ? resolved.scopeKey : null;
}
