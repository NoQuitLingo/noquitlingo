import { useI18n } from "@noquitlingo/i18n/react";
import type { AudiobookTranscriptChoicesModel } from "@noquitlingo/shared";
import { IntensiveTranscriptButton } from "../shared/IntensiveSessionTools";
import { Dialog, DialogButton } from "../ui/Dialog";

export function AudiobookTranscriptPicker({
  model,
}: {
  model: AudiobookTranscriptChoicesModel;
}) {
  const { t, formatter } = useI18n();
  const { data, actions } = model;
  if (!data.available) return null;
  const busy = data.loading || data.saving;
  return (
    <>
      <IntensiveTranscriptButton
        data-testid="audiobook-transcript-picker-open"
        onClick={actions.open}
        className="max-w-[45%]"
      >
        <span className="truncate">{t("content:transcriptChoices.title")}</span>
      </IntensiveTranscriptButton>
      <Dialog
        isOpen={data.open}
        onClose={actions.close}
        title={t("content:transcriptChoices.title")}
        description={t("content:transcriptChoices.scope")}
        footer={
          <>
            {data.page?.items.length || data.canBack || data.canNext ? (
              <>
                <DialogButton
                  variant="secondary"
                  onClick={actions.back}
                  disabled={busy || !data.canBack}
                >
                  {t("common:actions.back")}
                </DialogButton>
                <DialogButton
                  variant="secondary"
                  onClick={actions.next}
                  disabled={busy || !data.canNext}
                >
                  {t("content:transcriptChoices.next")}
                </DialogButton>
              </>
            ) : null}
            <DialogButton variant="ghost" onClick={actions.close}>
              {t("common:actions.close")}
            </DialogButton>
          </>
        }
      >
        {busy ? <p role="status">{t("common:status.loading")}</p> : null}
        {data.error ? (
          <div role="alert">
            <p>{t(`content:transcriptChoices.${data.error}`)}</p>
            <DialogButton onClick={actions.retry}>
              {t("common:actions.retry")}
            </DialogButton>
          </div>
        ) : null}
        {data.page && !data.page.items.length ? (
          <p>{t("content:transcriptChoices.empty")}</p>
        ) : null}
        <ul className="space-y-2">
          {data.page?.items.map((item) => (
            <li key={item.publication_id}>
              <button
                type="button"
                data-testid={`audiobook-transcript-choice-${item.publication_id}`}
                disabled={busy}
                onClick={() => void actions.choose(item.publication_id)}
                className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-border-default p-3 text-start text-text-primary hover:bg-surface-raisedHover disabled:opacity-50"
              >
                <span>
                  {formatter.formatInstant(item.created_at, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </span>
                <span>
                  {t("content:transcriptChoices.segments", {
                    segments: formatter.formatNumber(item.segment_count),
                  })}
                </span>
                {data.page?.selected_publication_id === item.publication_id ? (
                  <span className="rounded bg-surface-raised px-2 text-xs">
                    {t("content:transcriptChoices.selected")}
                  </span>
                ) : null}
                {data.page?.default_publication_id === item.publication_id ? (
                  <span className="rounded bg-surface-raised px-2 text-xs">
                    {t("content:transcriptChoices.importedDefault")}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      </Dialog>
    </>
  );
}
