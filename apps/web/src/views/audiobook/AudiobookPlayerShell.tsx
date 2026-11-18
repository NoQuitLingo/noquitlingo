import type { ReactNode } from "react";
import { List, Loader2, PanelRight, X } from "lucide-react";
import type { MessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { BackChevronIcon } from "../../components/ui/DirectionalIcons";

export interface AudiobookTrack {
  index: number;
  title: string;
  start_time?: number;
}

export interface AudiobookPlayerShellProps {
  title?: string;
  tracks: AudiobookTrack[];
  trackCount?: number;
  currentTrack: number;
  showTrackList: boolean;
  isLoading: boolean;
  error?: MessageDescriptor | null;
  transcriptionFailed?: boolean;
  transcriptionPending?: boolean;
  onRetryTranscription?: () => void;
  content?: ReactNode;
  inspector?: ReactNode;
  onBack: () => void;
  onRetry?: () => void;
  onToggleTrackList: () => void;
  onCloseTrackList: () => void;
  onTrackChange: (trackIndex: number) => void;
}

/** Storybook/review shell for the intensive-listening layout. */
export function AudiobookPlayerShell({
  title,
  tracks,
  trackCount: trackCountProp,
  currentTrack,
  showTrackList,
  isLoading,
  error,
  transcriptionFailed,
  transcriptionPending,
  onRetryTranscription,
  content,
  inspector,
  onBack,
  onRetry,
  onToggleTrackList,
  onCloseTrackList,
  onTrackChange,
}: AudiobookPlayerShellProps) {
  const { formatMessage, formatter, t } = useI18n();
  const trackCount = trackCountProp ?? tracks.length;

  return (
    <div className="h-safe-viewport-titlebar flex flex-col bg-surface-canvas text-text-primary">
      <header className="z-50 flex h-14 shrink-0 items-center border-b border-border-subtle bg-surface-canvas/80 px-4 backdrop-blur-xl">
        <button
          onClick={onBack}
          className="group flex items-center gap-2 rounded-lg px-2 py-1.5 text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary"
        >
          <BackChevronIcon className="w-4 h-4 transition-transform ltr:group-hover:-translate-x-1 rtl:group-hover:translate-x-1" />
          <span className="text-xs font-bold uppercase tracking-widest">
            {t("content:audiobook.library")}
          </span>
        </button>

        {title ? (
          <h1 className="ms-4 flex-1 truncate text-sm font-semibold">
            {title}
          </h1>
        ) : null}

        {trackCount > 1 ? (
          <button
            onClick={onToggleTrackList}
            className={`ms-4 flex items-center gap-2 rounded-lg border px-3 py-1.5 transition-colors ${
              showTrackList
                ? "border-action-primary-bg/20 bg-action-primary-bg/10 text-action-primary-bg"
                : "border-border-default bg-surface-raised text-text-secondary hover:bg-surface-cardHover"
            }`}
            title={t("content:audiobook.toggleChapters")}
          >
            <PanelRight className="h-4 w-4" />
            <span className="hidden text-xs font-medium sm:inline">
              {t("content:audiobook.chapters")}
            </span>
          </button>
        ) : null}
      </header>

      {transcriptionFailed && content ? (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-border-subtle px-4 py-2 text-sm text-text-secondary"
        >
          <span>{t("content:audiobook.transcriptionJobFailed")}</span>
          <button
            type="button"
            disabled={transcriptionPending}
            onClick={onRetryTranscription}
            className="font-semibold text-action-primary-bg disabled:opacity-50"
          >
            {t("common:actions.retry")}
          </button>
        </div>
      ) : null}

      <div className="relative flex flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {isLoading ? (
            <div className="flex flex-1 items-center justify-center">
              <Loader2 className="h-8 w-8 animate-spin text-action-primary-bg" />
            </div>
          ) : error ? (
            <div className="flex flex-1 items-center justify-center px-6 text-text-muted">
              <div className="max-w-md text-center">
                <h2 className="mb-2 text-lg font-semibold text-text-primary">
                  {t("content:audiobook.readerUnavailable")}
                </h2>
                <p className="text-sm">{formatMessage(error)}</p>
                <div className="mt-5 flex justify-center gap-3">
                  {onRetry ? (
                    <button
                      type="button"
                      onClick={onRetry}
                      className="rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
                    >
                      {t("common:actions.retry")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={onBack}
                    className="rounded-full border border-border-default px-4 py-2 text-sm font-semibold text-text-primary"
                  >
                    {t("content:audiobook.backToAudiobooks")}
                  </button>
                </div>
              </div>
            </div>
          ) : content ? (
            content
          ) : (
            <div className="flex flex-1 items-center justify-center text-text-muted">
              <p>{t("content:audiobook.noRenderer")}</p>
            </div>
          )}
        </div>

        {trackCount > 1 && showTrackList ? (
          <div className="absolute inset-y-0 end-0 z-10 flex w-72 shrink-0 flex-col border-s border-border-default bg-surface-card shadow-float lg:static lg:inset-auto lg:w-80 lg:shadow-none">
            <div className="flex shrink-0 items-center justify-between border-b border-border-subtle p-3 lg:p-4">
              <h2 className="flex items-center gap-2 text-xs font-semibold lg:text-sm">
                <List className="h-3.5 w-3.5 text-action-primary-bg lg:h-4 lg:w-4" />
                {t("content:audiobook.chapters")}
              </h2>
              <button
                onClick={onCloseTrackList}
                aria-label={t("content:audiobook.closeChapters")}
                className="rounded-md p-1 hover:bg-surface-raisedHover lg:hidden"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-1.5 lg:p-2">
              {tracks.map((track) => (
                <button
                  key={track.index}
                  onClick={() => onTrackChange(track.index)}
                  className={`group mb-1 flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-start transition-all lg:gap-3 lg:px-3 lg:py-3 ${
                    track.index === currentTrack
                      ? "bg-action-primary-bg/10 text-action-primary-bg ring-1 ring-action-primary-bg/20"
                      : "text-text-secondary hover:bg-surface-raisedHover hover:text-text-primary"
                  }`}
                >
                  <span
                    className={`mt-0.5 shrink-0 font-mono text-[10px] lg:text-xs ${
                      track.index === currentTrack
                        ? "text-action-primary-bg/60"
                        : "text-text-muted group-hover:text-text-secondary"
                    }`}
                  >
                    {formatter.formatNumber(track.index + 1, {
                      minimumIntegerDigits: 2,
                      useGrouping: false,
                    })}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium leading-snug lg:text-sm">
                      {track.title}
                    </div>
                    {track.start_time !== undefined ? (
                      <div className="mt-0.5 text-[10px] opacity-50 lg:mt-1 lg:text-xs">
                        {formatter.formatDuration(track.start_time, {
                          maxUnits: 3,
                          unitDisplay: "narrow",
                        })}
                      </div>
                    ) : null}
                  </div>
                  {track.index === currentTrack ? (
                    <div className="mt-1 h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-action-primary-bg lg:mt-1.5 lg:h-2 lg:w-2" />
                  ) : null}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {inspector ? (
          <div className="absolute inset-y-0 end-0 z-20 w-96 shrink-0 overflow-y-auto border-s border-border-default bg-surface-card shadow-float">
            {inspector}
          </div>
        ) : null}
      </div>
    </div>
  );
}
