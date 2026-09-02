import type { EpisodeProgressFilter } from "./podcastFeedProgressFilter";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";

export const getErrorMessage = (
  error: unknown,
  fallback = "We couldn't complete this podcast action. Try again.",
  operation = "podcast.action",
): string =>
  resolveWebActionFailure(
    error,
    { title: "Podcast action not completed", message: fallback },
    { operation },
  ).message;

export function formatDuration(seconds: number | null | undefined) {
  if (!seconds) return "";
  const hours = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${mins}m`;
  }
  return `${mins} min`;
}

export function formatDate(dateStr: string | null | undefined) {
  if (!dateStr) return "";
  const date = new Date(dateStr);
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function formatFileSize(bytes: number | null | undefined) {
  if (!bytes) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return `${bytes.toFixed(1)} ${units[i]}`;
}

export function getEmptyEpisodeMessage(
  episodeQuery: string,
  progressFilter: EpisodeProgressFilter,
) {
  return episodeQuery
    ? "No episodes match this keyword."
    : progressFilter === "unfinished"
      ? "No unfinished episodes in this feed."
      : progressFilter === "finished"
        ? "No finished episodes in this feed."
        : "No episodes available in this feed.";
}
