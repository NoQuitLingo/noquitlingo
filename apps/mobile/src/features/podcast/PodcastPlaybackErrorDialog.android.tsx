import { Host } from "@expo/ui";
import { AlertDialog, Text, TextButton } from "@expo/ui/jetpack-compose";

import type { PodcastPlaybackErrorDialogProps } from "./PodcastPlaybackErrorDialog.types";

export function PodcastPlaybackErrorDialog({
  visible,
  title,
  message,
  canRetry,
  onDismiss,
  onRetry,
}: PodcastPlaybackErrorDialogProps) {
  if (!visible) return null;

  return (
    <Host matchContents>
      <AlertDialog onDismissRequest={onDismiss}>
        <AlertDialog.Title>
          <Text>{title}</Text>
        </AlertDialog.Title>
        <AlertDialog.Text>
          <Text>{message}</Text>
        </AlertDialog.Text>
        <AlertDialog.ConfirmButton>
          <TextButton onClick={canRetry ? onRetry : onDismiss}>
            <Text>{canRetry ? "Retry" : "OK"}</Text>
          </TextButton>
        </AlertDialog.ConfirmButton>
        {canRetry ? (
          <AlertDialog.DismissButton>
            <TextButton onClick={onDismiss}>
              <Text>Not now</Text>
            </TextButton>
          </AlertDialog.DismissButton>
        ) : null}
      </AlertDialog>
    </Host>
  );
}
