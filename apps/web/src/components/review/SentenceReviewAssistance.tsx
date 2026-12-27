import { Loader2, RefreshCw } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { useI18n } from "@noquitlingo/i18n/react";

import { ForwardArrowIcon } from "../ui/DirectionalIcons";

export function SentenceReviewHelpPanel({
  helpContent,
  helpStage,
  isLoadingHelp,
  isSubmitting,
  explanationDirection = "ltr",
  onRetryHelp,
}: {
  helpContent: string;
  helpStage: number;
  isLoadingHelp: boolean;
  isSubmitting: boolean;
  explanationDirection?: "ltr" | "rtl";
  onRetryHelp: () => void;
}) {
  const { t, formatter } = useI18n();
  const stage = Math.min(4, Math.max(1, helpStage));
  const stageLabel = t("learning:sentenceAssistance.stageProgress", {
    stage: formatter.formatNumber(stage),
    total: formatter.formatNumber(4),
  });

  return (
    <section
      aria-label={t("learning:sentenceAssistance.analysis")}
      aria-busy={isLoadingHelp}
      className="mt-3 space-y-3 rounded-t-[26px] rounded-b-xl border border-border-subtle bg-surface-card p-5"
    >
      <div
        role="progressbar"
        aria-label={t("learning:sentenceAssistance.analysis")}
        aria-valuemin={1}
        aria-valuemax={4}
        aria-valuenow={stage}
        aria-valuetext={stageLabel}
        className="flex gap-1.5"
      >
        {[1, 2, 3, 4].map((number) => (
          <span
            key={number}
            className={`h-1 flex-1 rounded-sm ${number <= stage ? "bg-action-primary-bg" : "bg-surface-subtle"}`}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 className="font-sans text-xs font-normal leading-[18px] text-text-muted">
          {t("learning:sentenceAssistance.analysis")}
        </h2>
        <div className="flex items-center gap-1">
          <span className="text-xs leading-[18px] text-text-secondary">
            {stageLabel}
          </span>
          <button
            type="button"
            onClick={onRetryHelp}
            disabled={isLoadingHelp || isSubmitting}
            title={t("common:actions.retry")}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-text-muted hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-action-primary-bg disabled:opacity-50"
          >
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      {isLoadingHelp && !helpContent ? (
        <div
          role="status"
          aria-label={stageLabel}
          className="flex justify-center py-4"
        >
          <Loader2
            aria-hidden="true"
            className="h-5 w-5 animate-spin text-text-primary"
          />
        </div>
      ) : (
        <div
          dir={stage >= 4 ? explanationDirection : "ltr"}
          className="space-y-3 break-words text-start text-sm leading-[23px] text-text-secondary [overflow-wrap:anywhere] [&_strong]:font-semibold [&_strong]:text-text-primary [&_li]:my-1 [&_ol]:list-decimal [&_ol]:ps-5 [&_ul]:list-disc [&_ul]:ps-5 [&_a]:underline [&_pre]:whitespace-pre-wrap"
        >
          <ReactMarkdown>{helpContent}</ReactMarkdown>
        </div>
      )}
    </section>
  );
}

export function SentenceReviewHelpActions({
  helpStage,
  isSubmitting,
  onHelpResponse,
  onSkipHelp,
}: {
  helpStage: number;
  isSubmitting: boolean;
  onHelpResponse: (remembered: boolean) => void;
  onSkipHelp: () => void;
}) {
  const { t } = useI18n();
  const actionClass =
    "flex min-h-[52px] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center text-[13px] font-semibold leading-[19px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action-primary-bg disabled:cursor-not-allowed disabled:opacity-50";
  return (
    <div className="shrink-0 space-y-2 border-t border-border-subtle bg-surface-canvas pt-3">
      <div className="flex gap-2.5">
        <button
          type="button"
          aria-label={t("learning:sentenceReview.stillUnclear")}
          onClick={() => onHelpResponse(false)}
          disabled={isSubmitting}
          className={`${actionClass} border-border bg-surface-card text-text-primary hover:bg-surface-raisedHover`}
        >
          <span>{t("learning:sentenceReview.stillUnclear")}</span>
          <span className="text-[11px] font-normal leading-4 text-text-muted">
            {t(
              helpStage >= 4
                ? "learning:sentenceReview.next"
                : "learning:sentenceReview.nextStage",
            )}
          </span>
        </button>
        <button
          type="button"
          aria-label={t("learning:sentenceReview.understandNow")}
          onClick={() => onHelpResponse(true)}
          disabled={isSubmitting}
          className={`${actionClass} border-action-primary-bg bg-action-primary-bg text-action-primary-fg hover:bg-action-primary-bg/90`}
        >
          <span>{t("learning:sentenceReview.understandNow")}</span>
          <ForwardArrowIcon aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>
      <button
        type="button"
        onClick={onSkipHelp}
        disabled={isSubmitting}
        className="flex min-h-11 w-full items-center justify-center rounded-lg text-[11px] leading-4 text-text-muted hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-action-primary-bg disabled:opacity-50"
      >
        {t("learning:sentenceReview.skipForNow")}
      </button>
    </div>
  );
}
