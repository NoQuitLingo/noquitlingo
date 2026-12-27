import type { MessageDescriptor } from "@noquitlingo/i18n";
import { ReadingOpeningState } from "./ReadingOpeningState";
import { ReadingLoadState } from "./ReadingLoadState";

/** Position reconciliation is owned by progress preparation, never a UI choice. */
export function ReadingEntryState({
  error,
  onRetry,
  onBack,
  backToLibrary,
}: {
  error?: MessageDescriptor | null;
  onRetry: () => void | Promise<unknown>;
  onBack: () => void;
  backToLibrary?: boolean;
}) {
  return error ? (
    <ReadingLoadState
      message={error}
      onRetry={() => {
        void onRetry();
      }}
      onBack={onBack}
      backToLibrary={backToLibrary}
    />
  ) : (
    <ReadingOpeningState />
  );
}
