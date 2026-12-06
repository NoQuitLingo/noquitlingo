import { useCallback } from "react";
import {
  useAiPermissions as useScopedAiPermissions,
  useAiFeaturePermission as useScopedFeaturePermission,
  useCacheAdmission,
  type AiPermissionUse,
} from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { readAiConsentIntents, useAiConsentIntents } from "./offlineAiConsent";

export type { AiFeaturePermission } from "@lumoralingo/shared";

export function useAiPermissions(active = true) {
  return useScopedAiPermissions(getMobileClientCache(), active);
}

export function useAiFeaturePermission(
  feature: AiPermissionUse,
  active = true,
) {
  const cache = getMobileClientCache();
  const { scope } = useCacheAdmission(cache);
  const { allowed, canUse, confirm } = useScopedFeaturePermission(
    cache,
    feature,
    active,
  );
  const id = feature === "podcast_alignment" ? "live_cc" : feature;
  const pending = useAiConsentIntents(scope);
  // A pending opt-in is never an authorization; honor a pending withdrawal
  // locally even before the server can receive it.
  const notWithdrawn = useCallback(
    () =>
      !!scope &&
      !readAiConsentIntents(scope).some(
        (intent) => intent.feature === id && !intent.enabled,
      ),
    [scope, id],
  );
  return {
    allowed:
      allowed &&
      !pending.some((intent) => intent.feature === id && !intent.enabled),
    canUse: useCallback(
      () => canUse() && notWithdrawn(),
      [canUse, notWithdrawn],
    ),
    confirm: useCallback(
      async () => notWithdrawn() && (await confirm()) && notWithdrawn(),
      [confirm, notWithdrawn],
    ),
  };
}
