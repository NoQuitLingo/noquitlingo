import { useCallback, useState } from "react";
import { usePodcastSubscriptionsReadModel } from "@lumoralingo/shared";
import {
  CacheReadError,
  cacheReadErrorForStatus,
} from "@lumoralingo/shared/client-cache";
import { authFetch } from "@lumoralingo/api";
import { getMobileClientCache } from "../../lib/mobileClientCache";

// Presentation denial survives observer remounts, but not a retired admission.
// SQL records stay available for an explicit successful reauthorization.
const admissionDenials = new WeakMap<object, CacheReadError>();

export function useMobilePodcastSubscriptions(
  options: {
    scopeKey?: string | null;
    enabled?: boolean;
    synchronize?: boolean;
  } = {},
) {
  const cache = getMobileClientCache();
  const [, changed] = useState(0);
  const request = useCallback(
    async (path: string, init?: RequestInit) => {
      const admission = cache.getAdmission();
      const response = await authFetch(path, init);
      // Failed synchronization retains SQL records. Confirmed access withdrawal
      // nevertheless retires this admission's presentation, without deleting the
      // records or allowing a late A→B→A response to hide the new account's view.
      if (
        admission &&
        cache.getAdmission() === admission &&
        !init?.signal?.aborted
      ) {
        if ([401, 403, 404, 410].includes(response.status)) {
          admissionDenials.set(
            admission,
            cacheReadErrorForStatus(response.status),
          );
          changed((value) => value + 1);
        } else if (response.ok) {
          admissionDenials.delete(admission);
          changed((value) => value + 1);
        }
      }
      return response;
    },
    [cache],
  );
  const model = usePodcastSubscriptionsReadModel({
    cache,
    request,
    enabled: options.enabled !== false,
    synchronize: options.synchronize,
  });
  const admission = cache.getAdmission();
  const denied = admission ? (admissionDenials.get(admission) ?? null) : null;
  return {
    feeds: denied ? [] : (model.data.value ?? []),
    isLoading: model.data.isLoading,
    hasLoaded:
      !denied && options.enabled !== false && model.data.value !== undefined,
    hasError: !!denied || !!model.data.error,
    failure: denied ?? model.data.error,
    refetch: model.actions.refresh,
  };
}
