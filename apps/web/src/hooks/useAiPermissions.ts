import type { AiConsentFeature } from "@lumoralingo/api";
import {
  useAiPermissions as useScopedAiPermissions,
  useAiFeaturePermission as useScopedFeaturePermission,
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
  feature: AiConsentFeature,
  active = true,
) {
  return useScopedFeaturePermission(
    getWebClientCache(),
    feature,
    active,
    getWebClientReadQueryClient(),
  );
}
