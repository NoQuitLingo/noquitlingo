import { useState } from "react";
import { Host } from "@expo/ui";
import { Alert, Button, SecureField, Text } from "@expo/ui/swift-ui";
import {
  autocorrectionDisabled,
  disabled,
  textInputAutocapitalization,
} from "@expo/ui/swift-ui/modifiers";
import { useI18n } from "@noquitlingo/i18n/react";

import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";
import { NativeDialogWithDetails } from "./NativeDialogWithDetails.ios";

export function NativeDialogRenderer({
  request,
  visible,
  onResolve,
}: NativeDialogRendererProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  if (!visible) return null;
  const input = request.input;
  const value = draft.trim();
  if (request.scrollableDetails || request.iosDetails) {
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
          {input ? (
            <SecureField
              placeholder={input.label}
              autoFocus
              maxLength={input.maxLength}
              modifiers={[
                autocorrectionDisabled(),
                textInputAutocapitalization("never"),
              ]}
              onTextChange={setDraft}
            />
          ) : null}
          <Button
            label={request.confirmLabel ?? t("common:actions.ok")}
            role={request.role === "destructive" ? "destructive" : undefined}
            modifiers={input ? [disabled(!value)] : undefined}
            onPress={() => {
              if (!input || value) onResolve(input ? value : true);
            }}
          />
          {request.kind !== "alert" ? (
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
