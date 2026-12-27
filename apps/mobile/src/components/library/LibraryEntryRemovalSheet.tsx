import { useI18n } from "@noquitlingo/i18n/react";
import type { useLibraryEntryRemoval } from "@noquitlingo/shared";

import { ConfirmationSheet } from "../ui/ConfirmationSheet";
import type { ConfirmationSheetProps } from "../ui/ConfirmationSheet.shared";
import { ConfirmationSheetContent } from "../ui/ConfirmationSheetContent";

type RemovalProps = ReturnType<typeof useLibraryEntryRemoval> & {
  cover?: ConfirmationSheetProps["cover"];
};

export function LibraryEntryRemovalSheet(props: RemovalProps) {
  return <RemovalConfirmation {...props} />;
}

/** Existing modal owners supply their own window. */
export function LibraryEntryRemovalContent(props: RemovalProps) {
  return <RemovalConfirmation {...props} embedded />;
}

function RemovalConfirmation({
  data: { selection, isRemoving, failed },
  actions,
  cover,
  embedded,
}: RemovalProps & { embedded?: boolean }) {
  const { t } = useI18n();
  const Sheet = embedded ? ConfirmationSheetContent : ConfirmationSheet;
  if (!selection) return null;

  // Preserve the translator's word order and isolate bidirectional book titles.
  const [before, after] = t("content:libraryRemoval.message", {
    title: "\uE000",
  }).split("\uE000");
  const { target } = selection;
  return (
    <Sheet
      key={target.itemId}
      testID="library-entry-removal"
      title={t("content:libraryRemoval.title")}
      message={{ before, emphasis: `\u2068${target.title}\u2069`, after }}
      cover={cover}
      squareCover={target.kind === "audiobook"}
      destructive
      busy={isRemoving}
      failure={failed ? t("content:libraryRemoval.failed") : undefined}
      cancelLabel={t("common:actions.cancel")}
      confirmLabel={t(
        isRemoving
          ? "content:libraryRemoval.pending"
          : "content:libraryRemoval.confirm",
      )}
      onCancel={() => actions.cancel(selection)}
      onConfirm={() => void actions.confirm(selection)}
    />
  );
}
