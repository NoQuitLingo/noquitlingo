import { Host } from "@expo/ui";
import { AlertDialog, Text, TextButton } from "@expo/ui/jetpack-compose";
import { useI18n } from "@lumoralingo/i18n/react";

import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";

export function NativeDialogRenderer({
  request,
  visible,
  onResolve,
}: NativeDialogRendererProps) {
  const { t } = useI18n();
  if (!visible) return null;

  return (
    <Host matchContents>
      <AlertDialog onDismissRequest={() => onResolve(false)}>
        <AlertDialog.Title>
          <Text>{request.title}</Text>
        </AlertDialog.Title>
        {request.message ? (
          <AlertDialog.Text>
            <Text>{request.message}</Text>
          </AlertDialog.Text>
        ) : null}
        <AlertDialog.ConfirmButton>
          <TextButton onClick={() => onResolve(true)}>
            <Text>{request.confirmLabel ?? t("common:actions.ok")}</Text>
          </TextButton>
        </AlertDialog.ConfirmButton>
        {request.kind === "confirm" ? (
          <AlertDialog.DismissButton>
            <TextButton onClick={() => onResolve(false)}>
              <Text>{request.cancelLabel ?? t("common:actions.cancel")}</Text>
            </TextButton>
          </AlertDialog.DismissButton>
        ) : null}
      </AlertDialog>
    </Host>
  );
}
