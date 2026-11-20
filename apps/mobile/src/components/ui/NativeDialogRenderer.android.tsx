import { useWindowDimensions } from "react-native";
import { Host } from "@expo/ui";
import {
  AlertDialog,
  Column,
  Text,
  TextButton,
} from "@expo/ui/jetpack-compose";
import {
  height,
  verticalScroll,
  wrapContentHeight,
} from "@expo/ui/jetpack-compose/modifiers";
import { useI18n } from "@lumoralingo/i18n/react";

import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";
import { getScrollableAlertMaxHeight } from "./scrollableAlertLayout";

export function NativeDialogRenderer({
  request,
  visible,
  onResolve,
}: NativeDialogRendererProps) {
  const { t } = useI18n();
  const { height: windowHeight, fontScale } = useWindowDimensions();
  if (!visible) return null;

  const details = request.scrollableDetails?.content;

  return (
    <Host matchContents>
      <AlertDialog
        modifiers={
          details
            ? [
                height(getScrollableAlertMaxHeight(windowHeight, fontScale)),
                wrapContentHeight(),
              ]
            : undefined
        }
        onDismissRequest={() => onResolve(false)}
      >
        <AlertDialog.Title>
          <Text>{request.title}</Text>
        </AlertDialog.Title>
        {details ? (
          <AlertDialog.Text>
            <Column verticalArrangement={{ spacedBy: 12 }}>
              {request.message ? <Text>{request.message}</Text> : null}
              <Text modifiers={[verticalScroll()]}>{details}</Text>
            </Column>
          </AlertDialog.Text>
        ) : request.message ? (
          <AlertDialog.Text>
            <Text modifiers={[verticalScroll()]}>{request.message}</Text>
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
