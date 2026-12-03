import { useRef, useState } from "react";
import { Shield } from "lucide-react";
import { aiConsentApi, ApiError, type AiConsentChoice } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { formatAiConsentDisclosure } from "@lumoralingo/shared";
import { useOptionalToast } from "../../components/ui/Toast";
import { useAiPermissions } from "../../hooks/useAiPermissions";
import { SettingsRow, SettingsSection, Toggle } from "./SettingsControls";

export function AiPermissionsPanel() {
  const i18n = useI18n();
  const { t } = i18n;
  const notice = useOptionalToast();
  const { scope, client, query, queryKey, isCurrent } = useAiPermissions();
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const filter = { queryKey, exact: true } as const;

  async function save(choice: AiConsentChoice, enabled: boolean) {
    if (!scope || !isCurrent() || saving.current) return;
    saving.current = true;
    setPending(true);
    try {
      const saved = await aiConsentApi.update(scope, {
        feature: choice.feature,
        enabled,
        disclosure_version: choice.disclosure_version,
      });
      if (!isCurrent()) return;
      await client.cancelQueries(filter);
      if (isCurrent()) client.setQueryData(queryKey, saved);
    } catch (error) {
      if (!isCurrent()) return;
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
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  return (
    <SettingsSection
      navigationId="ai-permissions"
      title={t("settings:aiConsent.title")}
      icon={Shield}
    >
      {query.isError ? (
        <button
          type="button"
          className="text-sm text-text-secondary underline"
          onClick={() => void query.refetch()}
        >
          {t("settings:aiConsent.loadFailed")} {t("common:actions.retry")}
        </button>
      ) : !scope || query.data?.choices.length === 0 ? (
        <p className="text-sm text-text-muted">
          {t("settings:aiConsent.unavailable")}
        </p>
      ) : query.isPending ? (
        <p className="text-sm text-text-muted" role="status">
          {t("common:status.loading")}
        </p>
      ) : (
        query.data?.choices.map((choice) => {
          const prefix = `settings:aiConsent.${choice.feature}` as const;
          const title = t(`${prefix}.title`);
          return (
            <SettingsRow
              key={choice.feature}
              title={title}
              layout="inline"
              description={formatAiConsentDisclosure(choice, i18n)}
            >
              <Toggle
                ariaLabel={title}
                value={choice.enabled}
                disabled={pending}
                onChange={(enabled) => void save(choice, enabled)}
              />
            </SettingsRow>
          );
        })
      )}
    </SettingsSection>
  );
}
