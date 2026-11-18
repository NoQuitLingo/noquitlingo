import React from "react";
import type { MessageDescriptor } from "@lumoralingo/i18n";
import { MobileReadingLoadState } from "./native/MobileReadingLoadState";

/** Reconciliation is automatic; entry only exposes loading/access failures. */
export function ReadingEntryState({
  error,
  isMigrationBlocked,
  onBack,
  onRetry,
}: {
  error: MessageDescriptor | null;
  isMigrationBlocked?: boolean;
  onBack: () => void;
  onRetry: () => void | Promise<unknown>;
}) {
  return (
    <MobileReadingLoadState
      error={error}
      isMigrationBlocked={isMigrationBlocked}
      onBack={onBack}
      onRetry={() => {
        void onRetry();
      }}
    />
  );
}
