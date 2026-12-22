import type { MessageDescriptor } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";

import { BackIconButton } from "../ui";
import { RetryIconButton } from "../ui/RetryIconButton";

export interface ReadingLoadStateProps {
  message: MessageDescriptor;
  onRetry: () => void;
  onBack: () => void;
  backToLibrary?: boolean;
}

export function ReadingLoadState({
  message,
  onRetry,
  onBack,
  backToLibrary = false,
}: ReadingLoadStateProps) {
  const { t, formatMessage } = useI18n();
  return (
    <main className="h-safe-viewport flex items-center justify-center bg-surface-canvas px-5 text-text-primary">
      <section
        role="alert"
        className="w-full max-w-lg rounded-2xl border border-border bg-surface-card p-6 shadow-xl"
      >
        <header className="text-start">
          <div className="grid grid-cols-[2.5rem_minmax(0,1fr)] items-start gap-3 sm:gap-4">
            <BackIconButton
              label={t(
                backToLibrary
                  ? "reading:actions.backToLibrary"
                  : "reading:actions.back",
              )}
              onClick={onBack}
            />
            <h1 className="min-w-0 text-2xl font-semibold">
              {t("reading:loadState.unavailable")}
            </h1>
          </div>
          <p className="mt-3 flex items-center gap-1 text-sm leading-6 text-text-secondary">
            <span>{formatMessage(message)}</span>
            <RetryIconButton
              label={t("reading:loadState.retryA11y")}
              onClick={onRetry}
            />
          </p>
        </header>
      </section>
    </main>
  );
}
