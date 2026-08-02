export interface ReadingLoadStateProps {
  code?: string | null;
  message: string;
  onRetry: () => void;
  onBack: () => void;
}

export function ReadingLoadState({
  code,
  message,
  onRetry,
  onBack,
}: ReadingLoadStateProps) {
  return (
    <main className="h-safe-viewport flex items-center justify-center bg-surface-canvas px-5 text-text-primary">
      <section
        role="alert"
        className="w-full max-w-lg rounded-2xl border border-border bg-surface-card p-6 text-center shadow-xl"
      >
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-action-primary-bg">
          {code === "epub_migration_blocked" ? "Learning migration" : "Reading"}
        </p>
        <h1 className="mt-3 text-2xl font-semibold">Book unavailable</h1>
        <p className="mt-3 text-sm leading-6 text-text-secondary">{message}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={onRetry}
            className="rounded-xl bg-action-primary-bg px-5 py-2.5 text-sm font-semibold text-action-primary-fg"
          >
            Try again
          </button>
          <button
            type="button"
            onClick={onBack}
            className="rounded-xl border border-border bg-surface-raised px-5 py-2.5 text-sm font-semibold text-text-primary"
          >
            Back to library
          </button>
        </div>
      </section>
    </main>
  );
}
