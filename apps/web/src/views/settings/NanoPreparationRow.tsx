import {
  CircleCheck,
  Clock3,
  Download,
  LoaderCircle,
  RotateCw,
} from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  isNanoPreparing,
  nanoPreparationMessage,
  type NanoPreparationController,
} from "@lumoralingo/shared/speech/nano/preparation";
import { useNanoPreparation } from "@lumoralingo/shared/speech/nano/use-preparation";
import { webNanoPreparation } from "../../services/NanoSpeechService";

/** The whole asset bundle is one compact, neutral subrow. No saved-state button. */
export function NanoPreparationRow({
  controller = webNanoPreparation,
}: {
  controller?: NanoPreparationController;
}) {
  const state = useNanoPreparation(controller);
  const { t, formatter, formatMessage } = useI18n();
  const busy = isNanoPreparing(state.status);
  const actionable = state.status === "idle" || state.status === "error";
  const progress = state.totalBytes
    ? state.completedBytes / state.totalBytes
    : 0;
  const label =
    state.status === "error"
      ? t("settings:lookupPronunciation.preparationRetryNeeded")
      : formatMessage(nanoPreparationMessage(state.status, state.persistent));
  const summary = busy
    ? t("settings:lookupPronunciation.preparationProgress", {
        completed: formatter.formatFileSize(state.completedBytes),
        total: formatter.formatFileSize(state.totalBytes),
      })
    : state.status === "idle"
      ? t("settings:lookupPronunciation.preparationDownloadSize", {
          size: formatter.formatFileSize(state.totalBytes),
        })
      : label;
  const Icon =
    state.status === "ready"
      ? state.persistent
        ? CircleCheck
        : Clock3
      : state.status === "error"
        ? RotateCw
        : Download;
  return (
    <div
      className="-mt-3 ms-8 flex min-h-8 min-w-0 items-center gap-2 border-s border-border-subtle ps-3 text-xs text-text-muted"
      data-testid="settings-nano-preparation-row"
      data-state={state.status}
      data-persistent={state.persistent}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 leading-4">
          <span>{t("settings:lookupPronunciation.preparationTitle")}</span>
          <span>{summary}</span>
        </div>
        <span role="status" className="sr-only">
          {label}
        </span>
        {busy && (
          <div
            role="progressbar"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            className="h-0.5 w-full overflow-hidden rounded-full bg-surface-subtle"
          >
            <div
              className="h-full bg-text-primary"
              style={{ width: `${progress * 100}%` }}
            />
          </div>
        )}
      </div>
      {actionable ? (
        <button
          type="button"
          aria-label={t(
            state.status === "error"
              ? "settings:lookupPronunciation.preparationRetry"
              : "settings:lookupPronunciation.preparationStart",
          )}
          title={t(
            state.status === "error"
              ? "settings:lookupPronunciation.preparationRetry"
              : "settings:lookupPronunciation.preparationStart",
          )}
          onClick={() => {
            void controller.retry();
          }}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <Icon aria-hidden="true" className="h-4 w-4" />
        </button>
      ) : (
        <div className="flex h-8 w-8 shrink-0 items-center justify-center">
          {busy ? (
            <LoaderCircle
              aria-hidden="true"
              className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
            />
          ) : (
            <Icon aria-hidden="true" className="h-3.5 w-3.5" />
          )}
        </div>
      )}
    </div>
  );
}
