import {
  useAiPermissions as useScopedAiPermissions,
  useAiFeaturePermission as useScopedFeaturePermission,
  type AiPermissionUse,
} from "@lumoralingo/shared";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../lib/webClientCache";

export function useAiPermissions(active = true) {
  return useScopedAiPermissions(
    getWebClientCache(),
    active,
    getWebClientReadQueryClient(),
  );
}

export function useAiFeaturePermission(
  feature: AiPermissionUse,
  active = true,
) {
  return useScopedFeaturePermission(
    getWebClientCache(),
    feature,
    active,
    getWebClientReadQueryClient(),
  );
}
