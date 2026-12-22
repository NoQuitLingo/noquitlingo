import {
  message as describeMessage,
  type LocaleFormatter,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import type { ActionFailureFallback } from "@noquitlingo/shared";

import { resolveWebActionFailure } from "../../utils/actionFailureReporting";
import type { EpisodeProgressFilter } from "./podcastFeedProgressFilter";

const DEFAULT_PODCAST_FAILURE: ActionFailureFallback = {
  titleDescriptor: describeMessage("podcast:errors.actionTitle"),
  messageDescriptor: describeMessage("podcast:errors.actionMessage"),
};

type PodcastFailureFallback =
  string | MessageDescriptor | ActionFailureFallback;

function normalizePodcastFailureFallback(
  fallback: PodcastFailureFallback,
): ActionFailureFallback {
  if (typeof fallback === "string") {
    return {
      titleDescriptor: DEFAULT_PODCAST_FAILURE.titleDescriptor,
      message: fallback,
    };
  }
  if ("id" in fallback) {
    return {
      titleDescriptor: DEFAULT_PODCAST_FAILURE.titleDescriptor,
      messageDescriptor: fallback,
    };
  }
  return fallback;
}

export const getErrorMessage = (
  error: unknown,
  fallback: PodcastFailureFallback = DEFAULT_PODCAST_FAILURE,
  operation = "podcast.action",
): string =>
  resolveWebActionFailure(error, normalizePodcastFailureFallback(fallback), {
    operation,
  }).message;

export function formatDuration(
  seconds: number | null | undefined,
  formatter: LocaleFormatter,
): string {
  return seconds
    ? formatter.formatDuration(seconds, { maxUnits: 2, unitDisplay: "short" })
    : "";
}

export function formatDate(
  dateValue: string | null | undefined,
  formatter: LocaleFormatter,
): string {
  return dateValue
    ? formatter.formatInstant(dateValue, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : "";
}

export function formatFileSize(
  bytes: number | null | undefined,
  formatter: LocaleFormatter,
): string {
  return bytes ? formatter.formatFileSize(bytes) : "";
}

export function getEmptyEpisodeMessage(
  episodeQuery: string,
  progressFilter: EpisodeProgressFilter,
): MessageDescriptor {
  return episodeQuery
    ? describeMessage("podcast:feed.empty.search")
    : progressFilter === "unfinished"
      ? describeMessage("podcast:feed.empty.unfinished")
      : progressFilter === "finished"
        ? describeMessage("podcast:feed.empty.finished")
        : describeMessage("podcast:feed.empty.all");
}
