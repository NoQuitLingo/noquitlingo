import { useState } from "react";
import { AlertCircle, Headphones, RefreshCw, X } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";

import { useIncreasingProgress } from "../../hooks/useIncreasingProgress";
import PodcastArtworkImage from "./PodcastArtworkImage";

/** D09 compact task row with D08's unboxed retry glyph. Progress is a 0–1 fraction. */
export function PodcastDownloadTaskRow({
  title,
  artworkUrl,
  status,
  progress,
  onRetry,
  onCancel,
  errorCode,
  retryable = true,
}: {
  title: string;
  artworkUrl?: string | null;
  status: "downloading" | "error";
  progress: number;
  onRetry: () => void;
  onCancel: () => void;
  errorCode?: string;
  retryable?: boolean;
}) {
  const { t, formatter } = useI18n();
  const [failedArtworkUrl, setFailedArtworkUrl] = useState<string>();
  const failed = status === "error";
  const insecureAudio = failed && errorCode === "insecure_audio_source";
  const fraction = Number.isFinite(progress)
    ? Math.min(1, Math.max(0, progress))
    : 0;
  const easeProgress = useIncreasingProgress(failed ? null : fraction);
  const statusLabel = insecureAudio
    ? t("podcast:audioSecurity.message")
    : failed
      ? t("podcast:feed.episodeState.downloadFailed")
      : t("podcast:feed.episodeState.downloading", {
          progress: formatter.formatNumber(fraction, {
            style: "percent",
            maximumFractionDigits: 0,
          }),
        });
  const actionClass =
    "inline-flex h-11 w-11 shrink-0 items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-action-primary-bg";

  return (
    <article
      aria-label={title}
      className="flex min-h-14 items-center gap-2 border-b border-border-subtle py-1"
    >
      <div
        aria-hidden="true"
        className="relative flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-surface-subtle text-text-muted"
      >
        <Headphones className="h-4 w-4" />
        {artworkUrl && artworkUrl !== failedArtworkUrl && (
          <PodcastArtworkImage
            src={artworkUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
            onError={() => setFailedArtworkUrl(artworkUrl)}
          />
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-0.5">
        <h3
          title={title}
          className="truncate font-sans text-[13px] font-medium leading-[18px] text-text-primary"
        >
          {title}
        </h3>
        <div
          role={failed ? "status" : "progressbar"}
          aria-label={
            failed ? undefined : t("podcast:downloads.progress", { title })
          }
          aria-valuemin={failed ? undefined : 0}
          aria-valuemax={failed ? undefined : 100}
          aria-valuenow={failed ? undefined : Math.round(fraction * 100)}
          aria-valuetext={failed ? undefined : statusLabel}
          className={`flex items-center gap-2 text-[11px] leading-4 ${failed ? "text-status-error-fg" : "text-text-secondary"}`}
        >
          {failed && (
            <AlertCircle
              aria-hidden="true"
              className="h-[11px] w-[11px] shrink-0"
            />
          )}
          <span className={failed ? "break-words" : "truncate"}>
            {statusLabel}
          </span>
          {!failed ? (
            <span
              aria-hidden="true"
              className="h-1 w-14 shrink-0 overflow-hidden rounded-full bg-surface-raised sm:w-40"
            >
              <span
                className={`block h-full rounded-full bg-action-primary-bg ${easeProgress ? "motion-safe:transition-[width] motion-safe:duration-200 motion-safe:ease-out" : ""}`}
                style={{ width: `${fraction * 100}%` }}
              />
            </span>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center">
        {failed && retryable && !insecureAudio && (
          <button
            type="button"
            title={t("podcast:actions.retryDownload", { title })}
            onClick={onRetry}
            className={`${actionClass} text-text-primary`}
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
          </button>
        )}
        <button
          type="button"
          title={t("podcast:actions.cancelDownload", { title })}
          onClick={onCancel}
          className={`${actionClass} text-text-muted hover:text-text-primary`}
        >
          <X aria-hidden="true" className="h-[15px] w-[15px]" />
        </button>
      </div>
    </article>
  );
}
