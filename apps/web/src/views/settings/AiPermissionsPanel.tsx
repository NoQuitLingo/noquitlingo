import { useId } from "react";
import { Shield } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  formatAiConsentDisclosure,
  needsAiConsentReview,
  needsAlignmentReview,
} from "@lumoralingo/shared";
import { useAiPermissionEditor } from "../../hooks/useAiPermissionEditor";
import { SettingsRow, SettingsSection, Toggle } from "./SettingsControls";

export function AiPermissionsPanel() {
  const id = useId();
  const i18n = useI18n();
  const { t } = i18n;
  const { scope, query, data, pending, pendingFeature, save } =
    useAiPermissionEditor();

  return (
    <SettingsSection
      navigationId="ai-permissions"
      title={t("settings:aiConsent.title")}
      icon={Shield}
    >
      {query.isError && !data ? (
        <button
          type="button"
          className="text-sm text-text-secondary underline"
          onClick={() => void query.refetch()}
        >
          {t("settings:aiConsent.loadFailed")} {t("common:actions.retry")}
        </button>
      ) : !scope || data?.choices.length === 0 ? (
        <p className="text-sm text-text-muted">
          {t("settings:aiConsent.unavailable")}
        </p>
      ) : !data ? (
        <p className="text-sm text-text-muted" role="status">
          {t("common:status.loading")}
        </p>
      ) : (
        data.choices.map((choice) => {
          const prefix = `settings:aiConsent.${choice.feature}` as const;
          const title = t(`${prefix}.title`);
          const updatedId = needsAiConsentReview(choice)
            ? `${id}-updated-${choice.feature}`
            : undefined;
          return (
            <SettingsRow
              key={choice.feature}
              title={
                <>
                  {title}
                  {updatedId && (
                    <span
                      id={updatedId}
                      className="ms-3 inline-flex items-center gap-1.5 font-sans text-[13px] font-medium leading-[18px] tracking-normal text-status-updated-fg"
                    >
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-updated-dot"
                      />
                      {t("settings:aiConsent.updated")}
                    </span>
                  )}
                </>
              }
              layout="inline"
              description={formatAiConsentDisclosure(choice, i18n)}
            >
              {needsAlignmentReview(choice) && (
                <button
                  type="button"
                  disabled={pending}
                  className="me-3 text-sm font-semibold underline"
                  onClick={() => void save(choice, true)}
                >
                  {t("settings:aiConsent.allowAlignment")}
                </button>
              )}
              <Toggle
                ariaLabel={title}
                ariaDescribedBy={updatedId}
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
