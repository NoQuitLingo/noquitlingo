export type TranscriptVisualState =
  | "none"
  | "pending"
  | "processing"
  | "retranscribing"
  | "completed"
  | "failed";

export type TranscriptIconKind = "loader" | "alert" | "check" | "minus";
export type TranscriptActionIconKind = "loader" | "book";

export function resolveTranscriptStatus(
  status: string | undefined,
): TranscriptVisualState {
  if (
    status === "pending" ||
    status === "processing" ||
    status === "completed" ||
    status === "failed"
  ) {
    return status;
  }

  return "none";
}

export function resolveTranscriptVisualState({
  remoteStatus,
  localStatus,
  isRetranscribing = false,
}: {
  remoteStatus?: string;
  localStatus?: string;
  isRetranscribing?: boolean;
}): TranscriptVisualState {
  const baseStatus = resolveTranscriptStatus(localStatus || remoteStatus);
  if (
    isRetranscribing &&
    (baseStatus === "pending" ||
      baseStatus === "processing" ||
      baseStatus === "completed")
  ) {
    return "retranscribing";
  }

  return baseStatus;
}

export function isTranscriptActiveStatus(
  status: TranscriptVisualState,
): boolean {
  return (
    status === "pending" ||
    status === "processing" ||
    status === "retranscribing"
  );
}

export function getTranscriptBadgeMeta(status: TranscriptVisualState): {
  label: string;
  className: string;
} {
  switch (status) {
    case "completed":
      return {
        label: "Transcript Ready",
        className:
          "text-semantic-success bg-semantic-success/10 border-semantic-success/30",
      };
    case "pending":
    case "processing":
      return {
        label: "Transcribing",
        className:
          "text-accent-primary bg-accent-primary/10 border-accent-primary/25",
      };
    case "retranscribing":
      return {
        label: "Retranscribing",
        className:
          "text-accent-primary bg-accent-primary/10 border-accent-primary/25",
      };
    case "failed":
      return {
        label: "Transcript Failed",
        className:
          "text-semantic-danger bg-semantic-danger/10 border-semantic-danger/30",
      };
    default:
      return {
        label: "Transcript Missing",
        className: "text-text-secondary bg-bg-elevated border-border",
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
          "text-semantic-success bg-semantic-success/10 border-semantic-success/30",
        title:
          "Click to enter intensive listening. Press and hold to retranscribe.",
      };
    case "pending":
    case "processing":
      return {
        className:
          "text-accent-primary bg-accent-primary/10 border-accent-primary/25",
        title:
          "Transcription in progress. Press and hold to force restart if it seems stuck.",
      };
    case "retranscribing":
      return {
        className:
          "text-accent-primary bg-accent-primary/10 border-accent-primary/25",
        title:
          "Retranscription in progress. Press and hold to force restart if it seems stuck.",
      };
    case "failed":
      return {
        className:
          "text-semantic-danger bg-semantic-danger/10 border-semantic-danger/30",
        title: "Transcription failed, tap to retry",
      };
    default:
      return {
        className: "text-text-secondary bg-bg-elevated border-border",
        title: "Generate transcript",
      };
  }
}

export function getTranscriptDesktopButtonClass(
  status: TranscriptVisualState,
): string {
  switch (status) {
    case "completed":
      return "text-semantic-success hover:bg-semantic-success/10 hover:border-semantic-success/30";
    case "pending":
    case "processing":
    case "retranscribing":
      return "text-accent-primary hover:bg-accent-primary/10 hover:border-accent-primary/30";
    case "failed":
      return "text-semantic-danger hover:bg-semantic-danger/10 hover:border-semantic-danger/30";
    default:
      return "text-text-muted hover:text-accent-primary hover:bg-accent-primary/10 hover:border-accent-primary/20";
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
