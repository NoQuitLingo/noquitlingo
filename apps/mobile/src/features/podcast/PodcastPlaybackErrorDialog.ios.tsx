import { Host } from "@expo/ui";
import { Alert, Button, Text } from "@expo/ui/swift-ui";

import type { PodcastPlaybackErrorDialogProps } from "./PodcastPlaybackErrorDialog.types";

export function PodcastPlaybackErrorDialog({
  visible,
  title,
  message,
  canRetry,
  onDismiss,
  onRetry,
}: PodcastPlaybackErrorDialogProps) {
  return (
    <Host matchContents>
      <Alert
        title={title}
        isPresented={visible}
        onIsPresentedChange={(isPresented) => {
          if (!isPresented) onDismiss();
        }}
      >
        <Alert.Trigger>
          <Text>{""}</Text>
        </Alert.Trigger>
        <Alert.Actions>
          {canRetry ? <Button label="Retry" onPress={onRetry} /> : null}
          <Button
            label={canRetry ? "Not now" : "OK"}
            role={canRetry ? "cancel" : undefined}
            onPress={onDismiss}
          />
        </Alert.Actions>
        <Alert.Message>
          <Text>{message}</Text>
        </Alert.Message>
      </Alert>
    </Host>
  );
}
