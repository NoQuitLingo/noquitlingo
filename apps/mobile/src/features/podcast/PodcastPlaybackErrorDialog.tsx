import { useEffect, useRef } from "react";
import { Alert } from "react-native";

import type { PodcastPlaybackErrorDialogProps } from "./PodcastPlaybackErrorDialog.types";

// Fallback for non-native targets. Android and iOS resolve their platform files.
export function PodcastPlaybackErrorDialog({
  visible,
  title,
  message,
  canRetry,
  onDismiss,
  onRetry,
}: PodcastPlaybackErrorDialogProps) {
  const presentedRef = useRef(false);

  useEffect(() => {
    if (!visible) {
      presentedRef.current = false;
      return;
    }
    if (presentedRef.current) return;
    presentedRef.current = true;

    Alert.alert(
      title,
      message,
      canRetry
        ? [
            { text: "Not now", style: "cancel", onPress: onDismiss },
            { text: "Retry", onPress: onRetry },
          ]
        : [{ text: "OK", onPress: onDismiss }],
      { cancelable: true, onDismiss },
    );
  }, [canRetry, message, onDismiss, onRetry, title, visible]);

  return null;
}
