export const PODCAST_EPISODE_ACTION_BUTTON_CLASS =
  "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-transparent transition-colors";

export const PODCAST_EPISODE_ACTION_ICON_CLASS = "h-5 w-5";

export const PODCAST_EPISODE_COVER_SIZE_CLASS = "h-12 w-12 sm:h-14 sm:w-14";

export const PODCAST_EPISODE_COVER_ICON_CLASS = "size-2.5 sm:size-3";

export const PODCAST_EPISODE_COVER_FALLBACK_ICON_CLASS = "h-5 w-5";

export const PODCAST_EPISODE_ROW_CONTENT_CLASS =
  "flex items-start gap-2.5 px-1.5 py-2 sm:items-center sm:gap-3.5";

export function getPodcastEpisodeRowClass(isCurrent: boolean) {
  return `border-b border-border-subtle transition-colors ${
    isCurrent
      ? "bg-action-primary-bg/10"
      : "bg-surface-canvas/40 hover:bg-surface-raisedHover/60"
  }`;
}

export function getPodcastEpisodeTitleColorClass({
  isFinished,
  isCurrent,
  highlightOnHover = false,
}: {
  isFinished: boolean;
  isCurrent: boolean;
  highlightOnHover?: boolean;
}) {
  if (isFinished) return "text-text-muted";
  if (isCurrent) return "text-action-primary-bg";
  return highlightOnHover
    ? "text-text-primary group-hover:text-action-primary-bg/80"
    : "text-text-primary";
}
