import { useI18n } from "@noquitlingo/i18n/react";

import { AuthPanel } from "../../components/layout/AuthPageFrame";
import { BackIconButton } from "../../components/ui";

export interface RegistrationClosedPanelProps {
  onBackToLogin: () => void;
}

export function RegistrationClosedPanel({
  onBackToLogin,
}: RegistrationClosedPanelProps) {
  const { t } = useI18n();

  return (
    <AuthPanel>
      <header className="space-y-4 text-start">
        <div className="flex items-center gap-3">
          <BackIconButton
            label={t("auth:registrationClosed.back")}
            onClick={onBackToLogin}
            className="-ms-2 min-h-11 min-w-11"
          />
          <h1 className="min-w-0 break-words text-2xl font-bold leading-tight text-text-primary">
            {t("auth:registrationClosed.title")}
          </h1>
        </div>
        <p className="text-base leading-relaxed text-text-secondary">
          {t("auth:registrationClosed.message")}
        </p>
      </header>
    </AuthPanel>
  );
}
