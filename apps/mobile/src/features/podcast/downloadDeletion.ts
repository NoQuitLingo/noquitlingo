import { message as describeMessage } from "@noquitlingo/i18n";

import { confirmNativeDialog } from "../../components/ui/nativeDialog";

export async function confirmPodcastDownloadDeletion({
  episodeTitle,
  coverUri,
  coverUris = [],
  placeholderUri,
  signal,
  onConfirm,
}: {
  episodeTitle: string;
  coverUri?: string;
  coverUris?: readonly (string | null | undefined)[];
  placeholderUri?: string;
  signal?: AbortSignal;
  onConfirm: () => void | Promise<void>;
}) {
  if (signal?.aborted) return;
  const placeholder = placeholderUri?.trim();
  const [primary, ...fallbacks] = new Set(
    [coverUri, ...coverUris]
      .map((uri) => uri?.trim())
      .filter((uri): uri is string => Boolean(uri) && uri !== placeholder),
  );
  const confirmed = await confirmNativeDialog({
    title: describeMessage("podcast:player.download.deleteTitle"),
    message: describeMessage("podcast:player.download.deleteMessage", {
      title: episodeTitle,
    }),
    confirmLabel: describeMessage("common:actions.delete"),
    role: "destructive",
    coverUri: primary,
    ...(fallbacks.length && { coverFallbackUris: fallbacks }),
    signal,
  });
  if (confirmed && !signal?.aborted) await onConfirm();
}
