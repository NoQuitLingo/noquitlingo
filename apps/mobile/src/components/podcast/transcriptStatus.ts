export type TranscriptVisualState =
  | "none"
  | "pending"
  | "processing"
  | "completed"
  | "failed";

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
