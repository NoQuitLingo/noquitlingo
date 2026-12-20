import { message, type MessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import type { AnnotationIssue } from "./usePdfAnnotationState";

/** Recovery stays in the existing reader, never behind an offline-mode control.
 * Normal pending writes and healthy background revalidation are silent. */
export function PdfAnnotationNotice({
  issue,
  error,
  onRetry,
}: {
  issue?: AnnotationIssue;
  error?: MessageDescriptor;
  onRetry(): void | Promise<void>;
}) {
  const { t, formatMessage } = useI18n();
  const descriptor = issue
    ? message(
        issue === "conflict"
          ? "content:pdf.highlightConflict"
          : "content:pdf.highlightRestricted",
      )
    : error;
  if (!descriptor) return null;
  return (
    <div
      role="status"
      data-pdf-recovery-action="true"
      className="flex items-center justify-between gap-2 rounded border border-border-default bg-surface-card p-2 text-xs text-text-secondary"
    >
      <p>{formatMessage(descriptor)}</p>
      <RetryIconButton
        label={t(
          issue === "conflict"
            ? "content:pdf.highlightReload"
            : "content:pdf.retryHighlights",
        )}
        onClick={() => {
          if (issue === "conflict") window.location.reload();
          else void onRetry();
        }}
      />
    </div>
  );
}

export function PdfAnnotationStatus({
  status,
}: {
  status?: "saved" | "pending" | "conflict" | "restricted";
}) {
  const { t } = useI18n();
  if (!status || status === "saved") return null;
  return (
    <span className="block px-2 pb-1 text-xs text-text-muted">
      {t(
        status === "pending"
          ? "content:pdf.highlightPending"
          : status === "conflict"
            ? "content:pdf.highlightConflict"
            : "content:pdf.highlightRestricted",
      )}
    </span>
  );
}
