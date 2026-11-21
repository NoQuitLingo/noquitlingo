import { useCallback, useMemo, useSyncExternalStore } from "react";
import { onlineManager, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  aiConsentApi,
  type AiConsentFeature,
  type AiConsentRead,
} from "@lumoralingo/api";
import { useCacheAdmission } from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";

const subscribeOnline = (notify: () => void) => onlineManager.subscribe(notify);
const isOnline = () => onlineManager.isOnline();

// Memory only. An old account/backend runtime (including A → B → A) cannot
// offer a permission while the current account's choices are still loading.
export function useAiPermissions(active = true) {
  const cache = getMobileClientCache();
  const { scope, epoch } = useCacheAdmission(cache);
  const client = useQueryClient();
  const queryKey = useMemo(
    () => ["ai-permissions", scope, epoch] as const,
    [scope, epoch],
  );
  const read = useCallback(
    ({ signal }: { signal: AbortSignal }) => aiConsentApi.read(scope!, signal),
    [scope],
  );
  const query = useQuery({
    queryKey,
    queryFn: read,
    enabled: active && !!scope,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  const isCurrent = useCallback(() => {
    const admission = cache.getAdmission();
    return Boolean(
      scope && admission.scope === scope && admission.epoch === epoch,
    );
  }, [cache, scope, epoch]);

  const canUse = useCallback(
    (feature: AiConsentFeature) => {
      if (!active || !isCurrent() || !onlineManager.isOnline()) return false;
      const state = client.getQueryState<AiConsentRead>(queryKey);
      return (
        state?.status === "success" &&
        state.data?.choices.some(
          (choice) => choice.feature === feature && choice.enabled === true,
        ) === true
      );
    },
    [active, client, isCurrent, queryKey],
  );

  // Read the current grant before recording or uploading audio. The check
  // carries no audio, draft text or episode information.
  const confirm = useCallback(
    async (feature: AiConsentFeature) => {
      if (!canUse(feature)) return false;
      try {
        await client.fetchQuery({
          queryKey,
          queryFn: read,
          staleTime: 0,
          retry: false,
          networkMode: "always",
        });
        return canUse(feature);
      } catch {
        return false;
      }
    },
    [canUse, client, queryKey, read],
  );

  return { scope, query, queryKey, client, isCurrent, canUse, confirm };
}

export type AiFeaturePermission = {
  allowed: boolean;
  canUse: () => boolean;
  confirm: () => Promise<boolean>;
};

export function useAiFeaturePermission(
  feature: AiConsentFeature,
  active = true,
): AiFeaturePermission {
  const { canUse, confirm, query } = useAiPermissions(active);
  const online = useSyncExternalStore(subscribeOnline, isOnline, isOnline);
  const check = useCallback(() => canUse(feature), [canUse, feature]);
  const confirmPermission = useCallback(
    () => confirm(feature),
    [confirm, feature],
  );
  return {
    allowed: Boolean(online && query.isSuccess && query.data && check()),
    canUse: check,
    confirm: confirmPermission,
  };
}
