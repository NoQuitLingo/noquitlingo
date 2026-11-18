import type { MessageDescriptor } from "@lumoralingo/i18n";
import { ReadingOpeningState } from "./ReadingOpeningState";
import { ReadingLoadState } from "./ReadingLoadState";

/** Position reconciliation is owned by progress preparation, never a UI choice. */
export function ReadingEntryState({
  error,
  onRetry,
  onBack,
}: {
  error?: MessageDescriptor | null;
  onRetry: () => void | Promise<unknown>;
  onBack: () => void;
}) {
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
}
