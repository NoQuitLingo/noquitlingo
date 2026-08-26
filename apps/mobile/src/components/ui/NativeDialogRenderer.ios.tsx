import { Host } from "@expo/ui";
import { Alert, Button, Text } from "@expo/ui/swift-ui";

import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";

export function NativeDialogRenderer({
  request,
  visible,
  onResolve,
}: NativeDialogRendererProps) {
  if (!visible) return null;

  return (
    <Host matchContents>
      <Alert
        title={request.title}
        isPresented
        onIsPresentedChange={(isPresented) => {
          if (!isPresented) onResolve(false);
        }}
      >
        <Alert.Trigger>
          <Text>{""}</Text>
        </Alert.Trigger>
        <Alert.Actions>
          <Button
            label={request.confirmLabel}
            role={request.role === "destructive" ? "destructive" : undefined}
            onPress={() => onResolve(true)}
          />
          {request.kind === "confirm" ? (
            <Button
              label={request.cancelLabel ?? "Cancel"}
              role="cancel"
              onPress={() => onResolve(false)}
            />
          ) : null}
        </Alert.Actions>
        {request.message ? (
          <Alert.Message>
            <Text>{request.message}</Text>
          </Alert.Message>
        ) : null}
      </Alert>
    </Host>
  );
}
