import { useEffect, useRef } from "react";
import { Alert } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";
import { ScrollableNativeAlert } from "./ScrollableNativeAlert";

export function NativeDialogRenderer({
  request,
  visible,
  onResolve,
}: NativeDialogRendererProps) {
  const { locale, t } = useI18n();
  const onResolveRef = useRef(onResolve);
  onResolveRef.current = onResolve;

  useEffect(() => {
    if (!visible || (request.kind === "alert" && request.scrollableDetails))
      return;
    if (request.kind === "secure-prompt") {
      // Editable native prompts are supplied by the iOS and Android renderers.
      onResolveRef.current(false);
      return;
    }

    const buttons =
      request.kind === "confirm"
        ? [
            {
              text: request.cancelLabel ?? t("common:actions.cancel"),
              style: "cancel" as const,
              onPress: () => onResolveRef.current(false),
            },
            {
              text: request.confirmLabel ?? t("common:actions.ok"),
              style:
                request.role === "destructive"
                  ? ("destructive" as const)
                  : ("default" as const),
              onPress: () => onResolveRef.current(true),
            },
          ]
        : [
            {
              text: request.confirmLabel ?? t("common:actions.ok"),
              onPress: () => onResolveRef.current(true),
            },
          ];

    const message = [request.message, request.scrollableDetails?.content]
      .filter(Boolean)
      .join("\n\n");
    Alert.alert(request.title, message, buttons, {
      cancelable: true,
      onDismiss: () => onResolveRef.current(false),
    });
  }, [locale, request, t, visible]);

  return visible && request.kind === "alert" && request.scrollableDetails ? (
    <ScrollableNativeAlert
      title={request.title}
      message={request.message}
      details={request.scrollableDetails.content}
      confirmLabel={request.confirmLabel ?? t("common:actions.ok")}
      onResolve={onResolve}
    />
  ) : null;
}
