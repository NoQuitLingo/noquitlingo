import { Host } from "@expo/ui";
import { AlertDialog, Text, TextButton } from "@expo/ui/jetpack-compose";

import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";

export function NativeDialogRenderer({
  request,
  visible,
  onResolve,
}: NativeDialogRendererProps) {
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
            <Text>{request.confirmLabel}</Text>
          </TextButton>
        </AlertDialog.ConfirmButton>
        {request.kind === "confirm" ? (
          <AlertDialog.DismissButton>
            <TextButton onClick={() => onResolve(false)}>
              <Text>{request.cancelLabel ?? "Cancel"}</Text>
            </TextButton>
          </AlertDialog.DismissButton>
        ) : null}
      </AlertDialog>
    </Host>
  );
}
