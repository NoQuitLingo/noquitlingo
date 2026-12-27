import { useState } from "react";
import { useWindowDimensions } from "react-native";
import { Host } from "@expo/ui";
import {
  AlertDialog,
  Column,
  OutlinedTextField,
  Text,
  TextButton,
} from "@expo/ui/jetpack-compose";
import {
  height,
  verticalScroll,
  wrapContentHeight,
} from "@expo/ui/jetpack-compose/modifiers";
import { useI18n } from "@noquitlingo/i18n/react";

import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";
import { getScrollableAlertMaxHeight } from "./scrollableAlertLayout";

export function NativeDialogRenderer({
  request,
  visible,
  onResolve,
}: NativeDialogRendererProps) {
  const { t } = useI18n();
  const { height: windowHeight, fontScale } = useWindowDimensions();
  const [draft, setDraft] = useState("");
  const [expanded, setExpanded] = useState(false);
  if (!visible) return null;

  const details = request.scrollableDetails?.content;
  const input = request.input;
  const value = draft.trim();

  return (
    <Host matchContents>
      <AlertDialog
        modifiers={
          details && (expanded || request.kind === "alert")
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
        {input ? (
          <AlertDialog.Text>
            <OutlinedTextField
              autoFocus
              maxLength={input.maxLength}
              singleLine
              visualTransformation="password"
              keyboardOptions={{
                autoCorrectEnabled: false,
                keyboardType: "password",
              }}
              onValueChange={setDraft}
            >
              <OutlinedTextField.Placeholder>
                <Text>{input.label}</Text>
              </OutlinedTextField.Placeholder>
            </OutlinedTextField>
          </AlertDialog.Text>
        ) : request.kind === "confirm" && request.scrollableDetails ? (
          <AlertDialog.Text>
            <Column
              modifiers={[verticalScroll()]}
              verticalArrangement={{ spacedBy: 8 }}
            >
              {request.message ? <Text>{request.message}</Text> : null}
              <TextButton onClick={() => setExpanded(!expanded)}>
                <Text>
                  {expanded
                    ? t("common:actions.close")
                    : request.scrollableDetails.actionLabel}
                </Text>
              </TextButton>
              {expanded ? <Text>{details}</Text> : null}
            </Column>
          </AlertDialog.Text>
        ) : details ? (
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
          <TextButton
            enabled={!input || Boolean(value)}
            onClick={() => {
              if (!input || value) onResolve(input ? value : true);
            }}
          >
            <Text>{request.confirmLabel ?? t("common:actions.ok")}</Text>
          </TextButton>
        </AlertDialog.ConfirmButton>
        {request.kind !== "alert" ? (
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
