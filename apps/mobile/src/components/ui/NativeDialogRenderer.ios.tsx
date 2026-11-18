import { Host } from "@expo/ui";
import { Alert, Button, Text } from "@expo/ui/swift-ui";
import { useI18n } from "@lumoralingo/i18n/react";

import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";
import { NativeDialogWithDetails } from "./NativeDialogWithDetails.ios";

export function NativeDialogRenderer({
  request,
  visible,
  onResolve,
}: NativeDialogRendererProps) {
  const { t } = useI18n();
  if (!visible) return null;
  if (request.kind === "confirm" && request.iosDetails) {
    return (
      <NativeDialogWithDetails
        key={request.id}
        request={request}
        visible={visible}
        onResolve={onResolve}
      />
    );
  }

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
            label={request.confirmLabel ?? t("common:actions.ok")}
            role={request.role === "destructive" ? "destructive" : undefined}
            onPress={() => onResolve(true)}
          />
          {request.kind === "confirm" ? (
            <Button
              label={request.cancelLabel ?? t("common:actions.cancel")}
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
