import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { isTranscriptActiveStatus } from "@noquitlingo/shared";
import type { TranscriptVisualState } from "@noquitlingo/shared";
import {
  PODCAST_EPISODE_ACTION_HOVER_CLASS,
  PODCAST_EPISODE_NEUTRAL_ACTION_CLASS,
} from "./podcastEpisodeListStyles";

export {
  canShowPodcastTranscriptAction,
  isTranscriptActiveStatus,
  resolveTranscriptStatus,
  resolveTranscriptVisualState,
} from "@noquitlingo/shared";

export type {
  TranscriptStatus,
  TranscriptVisualState,
} from "@noquitlingo/shared";

export type TranscriptIconKind = "loader" | "alert" | "check" | "minus";
export type TranscriptActionIconKind = "loader" | "book" | "book-text";

export function getTranscriptBadgeMeta(status: TranscriptVisualState): {
  label: MessageDescriptor;
  className: string;
} {
  switch (status) {
    case "completed":
      return {
        label: describeMessage("podcast:feed.transcript.ready"),
        className:
          "text-status-success-fg bg-status-success-fg/10 border-status-success-fg/30",
      };
    case "pending":
    case "processing":
      return {
        label: describeMessage("podcast:feed.transcript.transcribing"),
        className:
          "text-action-primary-bg bg-action-primary-bg/10 border-action-primary-bg/25",
      };
    case "retranscribing":
      return {
        label: describeMessage("podcast:feed.transcript.retranscribing"),
        className:
          "text-action-primary-bg bg-action-primary-bg/10 border-action-primary-bg/25",
      };
    case "failed":
      return {
        label: describeMessage("podcast:feed.transcript.failed"),
        className:
          "text-status-error-fg bg-status-error-fg/10 border-status-error-fg/30",
      };
    default:
      return {
        label: describeMessage("podcast:feed.transcript.none"),
        className: "text-text-secondary bg-surface-raised border-border",
      };
  }
}

export function getTranscriptActionMeta(
  status: TranscriptVisualState,
  canTranscribe: boolean,
): {
  className: string;
  title: MessageDescriptor;
} {
  switch (status) {
    case "completed":
      return {
        className: "podcast-transcript-ready bg-surface-raised border-border",
        title: describeMessage(
          canTranscribe
            ? "podcast:feed.transcript.openHint"
            : "podcast:actions.openIntensive",
        ),
      };
    case "pending":
    case "processing":
      return {
        className:
          "text-action-primary-bg bg-action-primary-bg/10 border-action-primary-bg/25",
        title: describeMessage(
          canTranscribe
            ? "podcast:feed.transcript.progressHint"
            : "podcast:transcription.inProgressMessage",
        ),
      };
    case "retranscribing":
      return {
        className:
          "text-action-primary-bg bg-action-primary-bg/10 border-action-primary-bg/25",
        title: describeMessage(
          canTranscribe
            ? "podcast:feed.transcript.retranscriptionProgressHint"
            : "podcast:transcription.inProgressMessage",
        ),
      };
    case "failed":
      return {
        className:
          "text-status-error-fg bg-status-error-fg/10 border-status-error-fg/30",
        title: describeMessage("podcast:feed.transcript.failedRetryHint"),
      };
    default:
      return {
        className: "text-text-muted bg-surface-raised border-border",
        title: describeMessage("podcast:feed.transcript.generate"),
      };
  }
}

export function getTranscriptDesktopButtonClass(
  status: TranscriptVisualState,
): string {
  switch (status) {
    case "completed":
      return `podcast-transcript-ready ${PODCAST_EPISODE_ACTION_HOVER_CLASS}`;
    case "pending":
    case "processing":
    case "retranscribing":
      return "text-action-primary-bg hover:bg-action-primary-bg/10 hover:border-action-primary-bg/30";
    case "failed":
      return "text-status-error-fg hover:bg-status-error-fg/10 hover:border-status-error-fg/30";
    default:
      return PODCAST_EPISODE_NEUTRAL_ACTION_CLASS;
  }
}

export function getTranscriptStatusIconKind(
  status: TranscriptVisualState,
): TranscriptIconKind {
  if (isTranscriptActiveStatus(status)) {
    return "loader";
  }
  if (status === "failed") {
    return "alert";
  }
  if (status === "completed") {
    return "check";
  }
  return "minus";
}

export function getTranscriptActionIconKind(
  status: TranscriptVisualState,
): TranscriptActionIconKind {
  if (shouldRenderTranscriptSpinner(status)) return "loader";
  return status === "completed" ? "book-text" : "book";
}

export function shouldRenderTranscriptSpinner(
  status: TranscriptVisualState,
): boolean {
  return isTranscriptActiveStatus(status);
}

export function shouldRenderTranscriptBadge(
  status: TranscriptVisualState,
): boolean {
  return status !== "none";
}
