export type TranscriptStatus =
  "none" | "pending" | "processing" | "completed" | "failed";

export type TranscriptVisualState = TranscriptStatus | "retranscribing";

export function resolveTranscriptStatus(
  status: string | null | undefined,
): TranscriptStatus {
  if (
    status === "pending" ||
    status === "processing" ||
    status === "completed" ||
    status === "failed"
  ) {
    return status;
  }
  if (status === "queued") {
    return "pending";
  }
  if (status === "running") {
    return "processing";
  }

  return "none";
}

/** Existing transcripts and accepted jobs remain accessible without a new-job offer. */
export function canShowPodcastTranscriptAction(
  status: string | null | undefined,
  canTranscribe: boolean,
): boolean {
  if (canTranscribe || status === "retranscribing") return true;
  const resolved = resolveTranscriptStatus(status);
  return resolved === "completed" || isTranscriptActiveStatus(resolved);
}

export function resolveTranscriptVisualState({
  remoteStatus,
  localStatus,
  isRetranscribing = false,
}: {
  remoteStatus?: string | null;
  localStatus?: string | null;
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
