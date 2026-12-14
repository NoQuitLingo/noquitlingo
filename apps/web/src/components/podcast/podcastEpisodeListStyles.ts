import {
  MEDIA_LIST_ROW_DIVIDER_CLASS,
  MEDIA_LIST_ROW_SPACING_CLASS,
  MEDIA_LIST_ROW_SURFACE_CLASS,
} from "../ui/mediaListRowStyles";

export const PODCAST_EPISODE_ACTION_BUTTON_CLASS =
  "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-transparent transition-colors";

export const PODCAST_EPISODE_ACTION_HOVER_CLASS =
  "enabled:hover:border-action-primary-bg/20 enabled:hover:bg-action-primary-bg/10 enabled:hover:text-action-primary-bg";

export const PODCAST_EPISODE_NEUTRAL_ACTION_CLASS = `text-text-muted ${PODCAST_EPISODE_ACTION_HOVER_CLASS}`;

export const PODCAST_EPISODE_ACTION_ICON_CLASS = "h-5 w-5";
export const PODCAST_EPISODE_SWIPE_ICON_CLASS = "h-4 w-4";

export const PODCAST_EPISODE_COVER_SIZE_CLASS = "h-12 w-12 sm:h-14 sm:w-14";

export const PODCAST_EPISODE_COVER_ICON_CLASS = "size-2.5 sm:size-3";

export const PODCAST_EPISODE_COVER_FALLBACK_ICON_CLASS = "h-5 w-5";

export const PODCAST_EPISODE_ROW_CONTENT_CLASS = `flex items-start sm:items-center ${MEDIA_LIST_ROW_SPACING_CLASS}`;

export function getPodcastEpisodeRowClass(isCurrent: boolean) {
  return `${MEDIA_LIST_ROW_DIVIDER_CLASS} transition-colors ${
    isCurrent ? "bg-action-primary-bg/10" : MEDIA_LIST_ROW_SURFACE_CLASS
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
