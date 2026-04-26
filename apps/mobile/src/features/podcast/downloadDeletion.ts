import { Alert } from "react-native";

export function confirmPodcastDownloadDeletion({
  episodeTitle,
  onConfirm,
}: {
  episodeTitle: string;
  onConfirm: () => void;
}) {
  Alert.alert(
    "Delete download?",
    `Remove "${episodeTitle}" from this device? You can download it again later.`,
    [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: onConfirm },
    ],
  );
}
