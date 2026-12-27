import { useEffect } from "react";
import { useI18n } from "@noquitlingo/i18n/react";

import { ConfirmDialog } from "../../components/ui/Dialog";
import type { PdfAnnotationId } from "../../api/contentAnnotations";
import type { PdfSavedHighlight } from "./PdfJsPage";

type Props = {
  ids: PdfAnnotationId[];
  highlights: PdfSavedHighlight[];
  onClose: () => void;
  onConfirm: () => void;
};

export function PdfHighlightDeleteDialog({
  ids,
  highlights,
  onClose,
  onConfirm,
}: Props) {
  const { t, formatter } = useI18n();
  const selected = new Set(ids);
  const targets = highlights.filter((highlight) => selected.has(highlight.id));
  // A refresh can retire a target while the dialog is open. Never silently
  // substitute a new selection or delete a subset of the approved passages.
  const valid = targets.length > 0 && targets.length === ids.length;
  useEffect(() => {
    if (!valid) onClose();
  }, [valid, onClose]);
  if (!valid) return null;

  const excerpt = (highlight: PdfSavedHighlight) =>
    highlight.text.trim() ||
    t("content:pdf.highlightA11y", {
      id: formatter.formatNumber(highlights.indexOf(highlight) + 1),
      page: formatter.formatNumber(highlight.pageIndex + 1),
    });

  return (
    <ConfirmDialog
      isOpen
      title={t(
        targets.length === 1
          ? "content:pdf.deleteHighlight"
          : "content:pdf.confirmDelete",
      )}
      message={
        targets.length === 1 ? (
          excerpt(targets[0])
        ) : (
          <>
            <p>
              {t("content:pdf.highlights")} (
              {formatter.formatNumber(targets.length)})
            </p>
            <ol className="mt-2 list-decimal space-y-2 ps-5">
              {targets.map((target) => (
                <li key={target.id} dir="auto">
                  {excerpt(target)}
                </li>
              ))}
            </ol>
          </>
        )
      }
      confirmText={t("common:actions.delete")}
      confirmVariant="danger"
      onClose={onClose}
      onConfirm={() => {
        onClose();
        onConfirm();
      }}
    />
  );
}
