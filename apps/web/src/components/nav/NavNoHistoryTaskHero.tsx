import { useI18n } from "@lumoralingo/i18n/react";
import { ForwardArrowIcon } from "../ui/DirectionalIcons";

export type NavNoHistoryTaskHeroAction = {
  id: string;
  label: string;
  onClick: () => void;
  variant?: "primary" | "secondary";
};

interface NavNoHistoryTaskHeroProps {
  title?: string;
  description?: string;
  actions: NavNoHistoryTaskHeroAction[];
}

export default function NavNoHistoryTaskHero({
  title,
  description,
  actions,
}: NavNoHistoryTaskHeroProps) {
  const { t } = useI18n();
  const resolvedTitle =
    title ?? t("navigation:dashboard.home.firstSessionTitle");
  const resolvedDescription =
    description ?? t("navigation:dashboard.home.oneTapDescription");
  return (
    <div
      data-home-state="no-history"
      className="rounded-[2rem] border border-border bg-surface-card/95 p-5 shadow-card backdrop-blur-xl sm:p-7 lg:p-8"
    >
      <div className="grid gap-4">
        <section
          data-intent-group="start"
          className="p-0 sm:rounded-3xl sm:border sm:border-border-default sm:bg-surface-card/90 sm:p-6"
        >
          <h3 className="mt-2 text-2xl font-bold tracking-tight text-text-primary sm:text-3xl">
            {resolvedTitle}
          </h3>
          <p className="mt-2 max-w-xl text-sm text-text-secondary sm:text-base">
            {resolvedDescription}
          </p>

          <p className="mt-4 text-xs font-semibold uppercase tracking-wider text-text-primary">
            {t("navigation:dashboard.home.quickActions")}
          </p>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {actions.map((action, index) => {
              const isPrimary = action.variant === "primary" || index === 0;
              return (
                <button
                  key={action.id}
                  type="button"
                  onClick={action.onClick}
                  className={
                    isPrimary
                      ? "inline-flex items-center justify-center gap-2 rounded-2xl bg-action-primary-bg px-4 py-3.5 text-sm font-semibold text-text-inverse transition hover:opacity-90"
                      : "inline-flex items-center justify-center gap-2 rounded-2xl border border-border-default bg-surface-raised/75 px-4 py-2.5 text-sm font-medium text-text-secondary"
                  }
                >
                  {action.label}
                  {isPrimary ? <ForwardArrowIcon className="h-4 w-4" /> : null}
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
