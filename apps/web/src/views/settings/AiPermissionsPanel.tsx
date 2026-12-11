import { Shield } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import { formatAiConsentDisclosure } from "@lumoralingo/shared";
import { useAiPermissionEditor } from "../../hooks/useAiPermissionEditor";
import { SettingsRow, SettingsSection, Toggle } from "./SettingsControls";

export function AiPermissionsPanel() {
  const i18n = useI18n();
  const { t } = i18n;
  const { scope, query, pending, pendingFeature, save } =
    useAiPermissionEditor();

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
                dimWhenDisabled={pendingFeature === choice.feature}
                onChange={(enabled) => void save(choice, enabled)}
              />
            </SettingsRow>
          );
        })
      )}
    </SettingsSection>
  );
}
