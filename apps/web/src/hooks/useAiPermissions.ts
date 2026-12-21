import { createContext, useContext } from "react";
import {
  useAiPermissions as useScopedAiPermissions,
  useAiFeaturePermission as useScopedFeaturePermission,
  type AiPermissionUse,
  type AiConsentPolicy,
} from "@lumoralingo/shared";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../lib/webClientCache";
import { webConsent } from "./webAiConsent";

export const ConsentContext = createContext<AiConsentPolicy>({
  store: webConsent,
  prompt: async () => false,
  notify: () => {},
});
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
  const policy = useContext(ConsentContext);
  return useScopedFeaturePermission(
    getWebClientCache(),
    feature,
    active,
    policy,
    getWebClientReadQueryClient(),
  );
}
