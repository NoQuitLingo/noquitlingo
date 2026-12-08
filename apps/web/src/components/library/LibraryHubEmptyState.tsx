import { useId, type ReactNode } from "react";
import { Plus, type LucideIcon } from "lucide-react";
import { libraryHubLabeledActionClass } from "./libraryHubStyles";

export function LibraryHubEmptyState({
  icon: Icon,
  title,
  message,
  addAction,
  secondaryAction,
}: {
  icon: LucideIcon;
  title: string;
  message?: string;
  addAction?: { label: string; onClick: () => void };
  secondaryAction?: ReactNode;
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="mx-auto mt-4 flex w-full max-w-lg flex-col items-center rounded-2xl border border-border-default bg-surface-card px-6 py-8 text-center sm:mt-8 sm:px-10 sm:py-10"
    >
      <Icon className="h-10 w-10 text-text-muted" aria-hidden="true" />
      <h2
        id={titleId}
        className="mt-4 font-sans text-lg font-bold tracking-normal text-text-primary"
      >
        {title}
      </h2>
      {message ? (
        <p className="mt-2 max-w-sm break-words text-sm leading-5 text-text-muted">
          {message}
        </p>
      ) : null}
      {addAction && (
        <button
          type="button"
          className={`mt-5 ${libraryHubLabeledActionClass}`}
          onClick={addAction.onClick}
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{addAction.label}</span>
        </button>
      )}
      {secondaryAction}
    </section>
  );
}
