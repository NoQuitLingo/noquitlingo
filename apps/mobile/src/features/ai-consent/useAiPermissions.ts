import {
  useAiPermissions as useScopedAiPermissions,
  useAiFeaturePermission as useScopedFeaturePermission,
  type AiPermissionUse,
} from "@lumoralingo/shared";
import { getMobileClientCache } from "../../lib/mobileClientCache";

export type { AiFeaturePermission } from "@lumoralingo/shared";

export function useAiPermissions(active = true) {
  return useScopedAiPermissions(getMobileClientCache(), active);
}

export function useAiFeaturePermission(
  feature: AiPermissionUse,
  active = true,
) {
  return useScopedFeaturePermission(getMobileClientCache(), feature, active);
}
