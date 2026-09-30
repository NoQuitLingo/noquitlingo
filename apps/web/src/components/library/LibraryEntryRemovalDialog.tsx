import { useI18n } from "@lumoralingo/i18n/react";
import type { useLibraryEntryRemoval } from "@lumoralingo/shared";
import { ConfirmDialog } from "../ui";

/** Platform presentation only; the shared owner retains the exact selection. */
export function LibraryEntryRemovalDialog({
  removal,
}: {
  removal: ReturnType<typeof useLibraryEntryRemoval>;
}) {
  const { t } = useI18n();
  const { selection, isRemoving, failed } = removal.data;

  return (
    <ConfirmDialog
      isOpen={selection !== null}
      title={t("content:libraryRemoval.title")}
      message={
        <div className="space-y-3" aria-busy={isRemoving}>
          <p className="font-semibold text-text-primary" dir="auto">
            {selection?.target.title}
          </p>
          <p>
            {t("content:libraryRemoval.message", {
              title: selection?.target.title ?? "",
            })}
          </p>
          {failed ? (
            <p role="alert" className="text-status-error-fg">
              {t("content:libraryRemoval.failed")}
            </p>
          ) : null}
        </div>
      }
      confirmText={t(
        isRemoving
          ? "content:libraryRemoval.pending"
          : "content:libraryRemoval.confirm",
      )}
      cancelText={t("common:actions.cancel")}
      confirmVariant="danger"
      confirmDisabled={isRemoving}
      onClose={() => {
        if (selection && !isRemoving) removal.actions.cancel(selection);
      }}
      onConfirm={() => {
        if (selection && !isRemoving) return removal.actions.confirm(selection);
      }}
    />
  );
}
