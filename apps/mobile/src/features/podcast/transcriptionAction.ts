import { resolveTranscriptStatus } from "../../components/podcast/transcriptStatus";

export type PodcastTranscriptActionKind = "open" | "start" | "wait" | "retry";

export interface PodcastTranscriptAction {
  kind: PodcastTranscriptActionKind;
  label: string;
  description: string;
  disabled: boolean;
  force: boolean;
}

export function getPodcastTranscriptAction(
  status?: string,
): PodcastTranscriptAction {
  const resolved = resolveTranscriptStatus(status);

  if (resolved === "completed") {
    return {
      kind: "open",
      label: "Transcript Ready",
      description: "Open intensive listening",
      disabled: false,
      force: false,
    };
  }

  if (resolved === "pending" || resolved === "processing") {
    return {
      kind: "wait",
      label: "Transcribing",
      description: "Transcript generation is in progress",
      disabled: true,
      force: false,
    };
  }

  if (resolved === "failed") {
    return {
      kind: "retry",
      label: "Retry Transcript",
      description: "Try transcription again",
      disabled: false,
      force: true,
    };
  }

  return {
    kind: "start",
    label: "Generate Transcript",
    description: "Create transcript for intensive listening",
    disabled: false,
    force: false,
  };
}
