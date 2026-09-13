import type { MessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import type { ReadingProgressConflict } from "@lumoralingo/shared";
import { BackIconButton } from "../ui";
import { ReadingProgressConflictControls } from "./ReadingProgressConflictControls";
import { ReadingOpeningState } from "./ReadingOpeningState";
import { ReadingLoadState } from "./ReadingLoadState";

/** Entry preparation never publishes an unpositioned temporary reader. */
export function ReadingEntryState({
  title,
  error,
  conflict,
  onRetry,
  onBack,
}: {
  title?: string;
  error?: MessageDescriptor | null;
  conflict?: ReadingProgressConflict | null;
  onRetry: () => void | Promise<unknown>;
  onBack: () => void;
}) {
  const { t } = useI18n();
  if (!conflict)
    return error ? (
      <ReadingLoadState
        message={error}
        onRetry={() => {
          void onRetry();
        }}
        onBack={onBack}
      />
    ) : (
      <ReadingOpeningState />
    );
  return (
    <main className="h-safe-viewport flex flex-col bg-surface-canvas text-text-primary">
      <header className="flex items-center gap-3 border-b border-border bg-surface-card px-5 py-3">
        <BackIconButton
          label={t("reading:actions.backToLibrary")}
          onClick={onBack}
        />
        <h1 className="text-sm text-text-primary">{title}</h1>
      </header>
      <ReadingProgressConflictControls
        conflict={conflict}
        onResolved={onRetry}
      />
    </main>
  );
}
