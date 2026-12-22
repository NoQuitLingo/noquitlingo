import { router } from "expo-router";
import { message } from "@noquitlingo/i18n";
import {
  aiConsentPromptCopy,
  useAiPermissions as useScopedAiPermissions,
  useAiFeaturePermission as useScopedFeaturePermission,
  type AiPermissionUse,
  type AiConsentPolicy,
} from "@noquitlingo/shared";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { getMobileI18nRuntime } from "../../i18n/mobileI18n";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { mobileRoutes } from "../../navigation/routes";
import { mobileConsent } from "./offlineAiConsent";

export type { AiFeaturePermission } from "@noquitlingo/shared";

export const mobilePolicy: AiConsentPolicy = {
  store: mobileConsent,
  notify(key) {
    showNativeNotice({
      tone: key === "checking" ? "info" : "warning",
      message: message(`settings:aiConsent.${key}`),
      dedupeKey: `ai-consent-${key}`,
    });
  },
  async prompt(input) {
    const i18n = getMobileI18nRuntime();
    const { details, ...copy } = aiConsentPromptCopy(input, i18n);
    const label = i18n.t("settings:aiConsent.privacy");
    const confirmed = await confirmNativeDialog({
      ...copy,
      signal: input.signal,
      scrollableDetails: details
        ? { actionLabel: label, title: label, content: details }
        : undefined,
    });
    if (!confirmed || input.signal.aborted) return false;
    if (input.kind === "withdrawn") {
      router.push(mobileRoutes.settingsAiConsent() as never);
      return false;
    }
    return true;
  },
};
export function useAiPermissions(active = true) {
  return useScopedAiPermissions(getMobileClientCache(), active);
}

export function useAiFeaturePermission(
  feature: AiPermissionUse,
  active = true,
) {
  return useScopedFeaturePermission(
    getMobileClientCache(),
    feature,
    active,
    mobilePolicy,
  );
}
