import { useI18n } from "@lumoralingo/i18n/react";

interface ReadingOpeningStateProps {
  overlay?: boolean;
}

export function ReadingOpeningState({
  overlay = false,
}: ReadingOpeningStateProps) {
  const { t } = useI18n();
  return (
    <main
      className={`${
        overlay
          ? "fixed inset-x-0 bottom-0 top-[var(--lumoralingo-titlebar-height,0px)] z-[100]"
          : "relative h-safe-viewport"
      } flex items-center justify-center overflow-hidden bg-surface-canvas px-5 text-text-primary`}
    >
      <div
        aria-hidden="true"
        className="absolute left-1/2 top-[-14rem] h-[28rem] w-[28rem] -translate-x-1/2 rounded-full bg-action-primary-bg/10 blur-[120px]"
      />
      <section
        role="status"
        aria-label={t("reading:opening.title")}
        aria-live="polite"
        className="relative flex w-full max-w-md flex-col items-center text-center"
      >
        <p className="text-xs font-bold uppercase tracking-[0.22em] text-action-primary-bg">
          {t("reading:opening.label")}
        </p>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
          {t("reading:opening.title")}
        </h1>
        <p className="mt-3 text-sm leading-6 text-text-secondary">
          {t("reading:opening.restoring")}
        </p>
        <div
          aria-hidden="true"
          className="mt-8 w-full max-w-xs space-y-3 rounded-2xl border border-border/70 bg-surface-card/70 p-5"
        >
          <div className="h-2.5 w-4/5 rounded-full bg-surface-raised" />
          <div className="h-2.5 w-full rounded-full bg-surface-raised" />
          <div className="h-2.5 w-11/12 rounded-full bg-surface-raised" />
        </div>
      </section>
    </main>
  );
}
