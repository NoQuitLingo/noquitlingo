import { isTranscriptActiveStatus } from "@lumoralingo/shared";
import type { TranscriptVisualState } from "@lumoralingo/shared";

export {
  isTranscriptActiveStatus,
  resolveTranscriptStatus,
  resolveTranscriptVisualState,
} from "@lumoralingo/shared";

export type {
  TranscriptStatus,
  TranscriptVisualState,
} from "@lumoralingo/shared";

export type TranscriptIconKind = "loader" | "alert" | "check" | "minus";
export type TranscriptActionIconKind = "loader" | "book";

export function getTranscriptBadgeMeta(status: TranscriptVisualState): {
  label: string;
  className: string;
} {
  switch (status) {
    case "completed":
      return {
        label: "Transcript Ready",
        className:
          "text-status-success-fg bg-status-success-fg/10 border-status-success-fg/30",
      };
    case "pending":
    case "processing":
      return {
        label: "Transcribing",
        className:
          "text-action-primary-bg bg-action-primary-bg/10 border-action-primary-bg/25",
      };
    case "retranscribing":
      return {
        label: "Retranscribing",
        className:
          "text-action-primary-bg bg-action-primary-bg/10 border-action-primary-bg/25",
      };
    case "failed":
      return {
        label: "Transcript Failed",
        className:
          "text-status-error-fg bg-status-error-fg/10 border-status-error-fg/30",
      };
    default:
      return {
        label: "Transcript Missing",
        className: "text-text-secondary bg-surface-raised border-border",
      };
  }
}

export function getTranscriptActionMeta(status: TranscriptVisualState): {
  className: string;
  title: string;
} {
  switch (status) {
    case "completed":
      return {
        className:
          "text-status-success-fg bg-status-success-fg/10 border-status-success-fg/30",
        title:
          "Click to enter intensive listening. Press and hold to retranscribe.",
      };
    case "pending":
    case "processing":
      return {
        className:
          "text-action-primary-bg bg-action-primary-bg/10 border-action-primary-bg/25",
        title:
          "Transcription in progress. Press and hold to force restart if it seems stuck.",
      };
    case "retranscribing":
      return {
        className:
          "text-action-primary-bg bg-action-primary-bg/10 border-action-primary-bg/25",
        title:
          "Retranscription in progress. Press and hold to force restart if it seems stuck.",
      };
    case "failed":
      return {
        className:
          "text-status-error-fg bg-status-error-fg/10 border-status-error-fg/30",
        title: "Transcription failed, tap to retry",
      };
    default:
      return {
        className: "text-text-secondary bg-surface-raised border-border",
        title: "Generate transcript",
      };
  }
}

export function getTranscriptDesktopButtonClass(
  status: TranscriptVisualState,
): string {
  switch (status) {
    case "completed":
      return "text-status-success-fg hover:bg-status-success-fg/10 hover:border-status-success-fg/30";
    case "pending":
    case "processing":
    case "retranscribing":
      return "text-action-primary-bg hover:bg-action-primary-bg/10 hover:border-action-primary-bg/30";
    case "failed":
      return "text-status-error-fg hover:bg-status-error-fg/10 hover:border-status-error-fg/30";
    default:
      return "text-text-muted hover:text-action-primary-bg hover:bg-action-primary-bg/10 hover:border-action-primary-bg/20";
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
  if (isTranscriptActiveStatus(status)) {
    return "loader";
  }
  return "book";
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
