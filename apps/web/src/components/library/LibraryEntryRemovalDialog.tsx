import { useI18n } from "@noquitlingo/i18n/react";
import type { useLibraryEntryRemoval } from "@noquitlingo/shared";
import { ConfirmDialog } from "../ui";

/** Platform presentation only; the shared owner retains the exact selection. */
export function LibraryEntryRemovalDialog({
  removal,
}: {
  removal: ReturnType<typeof useLibraryEntryRemoval>;
}) {
  const { t } = useI18n();
  const { selection, isRemoving, failed } = removal.data;
  if (!selection) return null;

  // Keep the title in the translator's word order, isolated from the UI direction.
  const [beforeTitle, afterTitle] = t("content:libraryRemoval.message", {
    title: "\uE000",
  }).split("\uE000");

  return (
    <ConfirmDialog
      isOpen
      title={t("content:libraryRemoval.title")}
      message={
        <div className="space-y-3" aria-busy={isRemoving}>
          <p>
            {beforeTitle}
            <bdi className="font-semibold text-text-primary">
              {selection.target.title}
            </bdi>
            {afterTitle}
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
        if (!isRemoving) removal.actions.cancel(selection);
      }}
      onConfirm={() => {
        if (!isRemoving) return removal.actions.confirm(selection);
      }}
    />
  );
}
