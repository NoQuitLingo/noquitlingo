import { confirmNativeDialog } from "../../components/ui/nativeDialog";

export async function confirmPodcastDownloadDeletion({
  episodeTitle,
  onConfirm,
}: {
  episodeTitle: string;
  onConfirm: () => void;
}) {
  const confirmed = await confirmNativeDialog({
    title: "Delete download?",
    message: `Remove "${episodeTitle}" from this device? You can download it again later.`,
    confirmLabel: "Delete",
    role: "destructive",
  });
  if (confirmed) onConfirm();
}
