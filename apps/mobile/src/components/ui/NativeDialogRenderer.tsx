import { useEffect, useRef } from "react";
import { Alert } from "react-native";

import type { NativeDialogRendererProps } from "./NativeDialogRenderer.types";

export function NativeDialogRenderer({
  request,
  visible,
  onResolve,
}: NativeDialogRendererProps) {
  const onResolveRef = useRef(onResolve);
  onResolveRef.current = onResolve;

  useEffect(() => {
    if (!visible) return;

    const buttons =
      request.kind === "confirm"
        ? [
            {
              text: request.cancelLabel ?? "Cancel",
              style: "cancel" as const,
              onPress: () => onResolveRef.current(false),
            },
            {
              text: request.confirmLabel,
              style:
                request.role === "destructive"
                  ? ("destructive" as const)
                  : ("default" as const),
              onPress: () => onResolveRef.current(true),
            },
          ]
        : [
            {
              text: request.confirmLabel,
              onPress: () => onResolveRef.current(true),
            },
          ];

    Alert.alert(request.title, request.message, buttons, {
      cancelable: true,
      onDismiss: () => onResolveRef.current(false),
    });
  }, [request, visible]);

  return null;
}
