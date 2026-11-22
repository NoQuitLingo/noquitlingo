import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";

import { resolveTranscriptStatus } from "../../components/podcast/transcriptStatus";

export type PodcastTranscriptActionKind = "open" | "start" | "wait" | "retry";

export type PodcastTranscriptAction = {
  labelDescriptor: MessageDescriptor;
  descriptionDescriptor: MessageDescriptor;
  disabled: boolean;
  force: boolean;
} & (
  | { kind: "wait"; status: "pending" | "processing" }
  | { kind: Exclude<PodcastTranscriptActionKind, "wait"> }
);

export interface ResolveCanonicalPodcastTranscriptActionOptions {
  episodeId: number;
  localStatus?: string;
  fetchEpisodeStatus: (episodeId: number) => Promise<string | undefined>;
  upsertEpisodeTranscriptStatus?: (episodeId: number, status: string) => void;
}

export type PodcastTranscriptStartRequirement =
  "open" | "wait" | "download-first" | "wait-for-download" | "upload-and-start";

export function getPodcastTranscriptAction(
  status?: string,
): PodcastTranscriptAction {
  const resolved = resolveTranscriptStatus(status);

  if (resolved === "completed") {
    return {
      kind: "open",
      labelDescriptor: describeMessage("podcast:transcription.action.label"),
      descriptionDescriptor: describeMessage(
        "podcast:transcription.action.open",
      ),
      disabled: false,
      force: false,
    };
  }

  if (resolved === "pending" || resolved === "processing") {
    return {
      kind: "wait",
      status: resolved,
      labelDescriptor: describeMessage("podcast:transcription.action.label"),
      descriptionDescriptor: describeMessage(
        "podcast:transcription.action.wait",
      ),
      disabled: true,
      force: false,
    };
  }

  if (resolved === "failed") {
    return {
      kind: "retry",
      labelDescriptor: describeMessage("podcast:transcription.action.label"),
      descriptionDescriptor: describeMessage(
        "podcast:transcription.action.retry",
      ),
      disabled: false,
      force: true,
    };
  }

  return {
    kind: "start",
    labelDescriptor: describeMessage("podcast:transcription.action.label"),
    descriptionDescriptor: describeMessage(
      "podcast:transcription.action.start",
    ),
    disabled: false,
    force: false,
  };
}

export function getPodcastTranscriptStartRequirement({
  action,
  hasDownloadedAudio,
  hasActiveDownload,
}: {
  action: PodcastTranscriptAction;
  hasDownloadedAudio: boolean;
  hasActiveDownload: boolean;
}): PodcastTranscriptStartRequirement {
  if (action.kind === "open") {
    return "open";
  }

  if (action.disabled || action.kind === "wait") {
    return "wait";
  }

  if (hasDownloadedAudio) {
    return "upload-and-start";
  }

  if (hasActiveDownload) {
    return "wait-for-download";
  }

  return "download-first";
}

export function isPodcastTranscriptActionPressDisabled(
  _action: PodcastTranscriptAction,
) {
  return false;
}

export async function resolveCanonicalPodcastTranscriptAction({
  episodeId,
  localStatus,
  fetchEpisodeStatus,
  upsertEpisodeTranscriptStatus,
}: ResolveCanonicalPodcastTranscriptActionOptions) {
  const localAction = getPodcastTranscriptAction(localStatus);
  if (localAction.kind === "open") {
    return localAction;
  }

  try {
    const canonicalStatus = await fetchEpisodeStatus(episodeId);
    if (!canonicalStatus) {
      return localAction;
    }

    const resolvedStatus = resolveTranscriptStatus(canonicalStatus);
    upsertEpisodeTranscriptStatus?.(episodeId, resolvedStatus);
    return getPodcastTranscriptAction(resolvedStatus);
  } catch {
    return localAction;
  }
}
