import type { AiConsentFeature } from "@lumoralingo/api";
import {
  useAiPermissions as useScopedAiPermissions,
  useAiFeaturePermission as useScopedFeaturePermission,
} from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";

export type { AiFeaturePermission } from "@lumoralingo/shared";

export function useAiPermissions(active = true) {
  return useScopedAiPermissions(getMobileClientCache(), active);
}

export function useAiFeaturePermission(
  feature: AiConsentFeature,
  active = true,
) {
  return useScopedFeaturePermission(getMobileClientCache(), feature, active);
}
