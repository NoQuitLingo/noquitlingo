import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { getActiveMobilePersistenceScope } from "./persistenceScope";
import { getMobileClientCache } from "./mobileClientCache";
import { createCacheScope } from "@noquitlingo/shared/client-cache";

// The admission object changes on every runtime transition, including A→B→A.
// Reuse only a scope already verified in this exact runtime, never by account ID.
const verifiedScopes = new WeakMap<object, string>();

export function useActiveMobilePersistenceScopeKey() {
  const cache = getMobileClientCache();
  const admission = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getAdmission(), [cache]),
  );
  const { scope: cacheScope, epoch } = admission;
  const [resolved, setResolved] = useState<{
    cacheScope: string;
    epoch: number;
    scopeKey: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!cacheScope || verifiedScopes.has(admission)) return;

    void (async () => {
      try {
        const scope = await getActiveMobilePersistenceScope();
        if (
          !cancelled &&
          cache.getAdmission() === admission &&
          scope.accountId &&
          scope.backendBaseUrl &&
          createCacheScope(scope.backendBaseUrl, scope.accountId) === cacheScope
        ) {
          verifiedScopes.set(admission, scope.scopeId);
          setResolved({ cacheScope, epoch, scopeKey: scope.scopeId });
        }
      } catch {
        // An unavailable/malformed registry must not expose a legacy global scope.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [admission, cache, cacheScope, epoch]);

  return (
    verifiedScopes.get(admission) ??
    (resolved?.cacheScope === cacheScope && resolved.epoch === epoch
      ? resolved.scopeKey
      : null)
  );
}
