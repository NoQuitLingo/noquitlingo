import { useRef, useState } from "react";
import { aiConsentApi, ApiError, type AiConsentChoice } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { useOptionalToast } from "../components/ui/Toast";
import { useAiPermissions } from "./useAiPermissions";

export function useAiPermissionEditor(active = true) {
  const { t } = useI18n();
  const notice = useOptionalToast();
  const { scope, client, query, queryKey, isCurrent } =
    useAiPermissions(active);
  const [pendingFeature, setPendingFeature] = useState<
    AiConsentChoice["feature"] | null
  >(null);
  // Each write returns the full permissions snapshot. Keep writes serialized.
  const saving = useRef(false);

  async function save(choice: AiConsentChoice, enabled: boolean) {
    if (!scope || !isCurrent() || !query.isSuccess || saving.current)
      return false;
    saving.current = true;
    setPendingFeature(choice.feature);
    const filter = { queryKey, exact: true } as const;
    try {
      const saved = await aiConsentApi.update(scope, {
        feature: choice.feature,
        enabled,
        disclosure_version: choice.disclosure_version,
      });
      if (!isCurrent()) return false;
      await client.cancelQueries(filter);
      if (!isCurrent()) return false;
      client.setQueryData(queryKey, saved);
      return true;
    } catch (error) {
      if (!isCurrent()) return false;
      void client.resetQueries(filter);
      notice?.addToast(
        t(
          error instanceof ApiError &&
            error.code === "ai.consent.disclosure.changed"
            ? "settings:aiConsent.disclosureChanged"
            : "settings:aiConsent.saveFailed",
        ),
        "warning",
      );
      return false;
    } finally {
      saving.current = false;
      setPendingFeature(null);
    }
  }

  return {
    scope,
    query,
    pending: pendingFeature !== null,
    pendingFeature,
    save,
  };
}
