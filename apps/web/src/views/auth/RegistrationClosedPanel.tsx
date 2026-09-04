import { useI18n } from "@lumoralingo/i18n/react";

import { BackIconButton } from "../../components/ui";

export interface RegistrationClosedPanelProps {
  onBackToLogin: () => void;
}

export function RegistrationClosedPanel({
  onBackToLogin,
}: RegistrationClosedPanelProps) {
  const { t } = useI18n();

  return (
    <section className="relative w-full overflow-hidden rounded-3xl border border-border bg-surface-card/90 p-6 shadow-2xl backdrop-blur-2xl sm:p-8">
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-surface-card/40 to-transparent" />
      <header className="relative z-10 text-start">
        <div className="flex flex-col items-start gap-2 sm:grid sm:grid-cols-[2.5rem_minmax(0,1fr)] sm:items-start sm:gap-4">
          <BackIconButton
            label={t("auth:registrationClosed.back")}
            onClick={onBackToLogin}
          />
          <h1 className="min-w-0 whitespace-nowrap text-xl font-bold tracking-tight text-text-primary sm:text-2xl">
            {t("auth:registrationClosed.title")}
          </h1>
        </div>
        <p className="mt-4 text-sm font-light leading-relaxed text-text-muted">
          {t("auth:registrationClosed.message")}
        </p>
      </header>
    </section>
  );
}
