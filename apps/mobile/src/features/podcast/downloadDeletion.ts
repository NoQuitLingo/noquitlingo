import { message as describeMessage } from "@noquitlingo/i18n";

import { confirmNativeDialog } from "../../components/ui/nativeDialog";

export async function confirmPodcastDownloadDeletion({
  episodeTitle,
  coverUri,
  onConfirm,
}: {
  episodeTitle: string;
  coverUri?: string;
  onConfirm: () => void;
}) {
  const confirmed = await confirmNativeDialog({
    title: describeMessage("podcast:player.download.deleteTitle"),
    message: describeMessage("podcast:player.download.deleteMessage", {
      title: episodeTitle,
    }),
    confirmLabel: describeMessage("common:actions.delete"),
    role: "destructive",
    coverUri,
  });
  if (confirmed) onConfirm();
}
