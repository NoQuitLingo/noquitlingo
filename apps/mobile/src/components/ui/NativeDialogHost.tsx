import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, type AppStateStatus, StyleSheet, View } from "react-native";
import { isMessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { NativeDialogRenderer } from "./NativeDialogRenderer";
import {
  getActiveNativeDialog,
  resolveNativeDialog,
  subscribeToNativeDialogs,
  type NativeDialogText,
} from "./nativeDialog";

export function NativeDialogHost() {
  const { formatMessage, t } = useI18n();
  const request = useSyncExternalStore(
    subscribeToNativeDialogs,
    getActiveNativeDialog,
    getActiveNativeDialog,
  );
  const [appState, setAppState] = useState<AppStateStatus>(() => {
    const currentState = AppState.currentState;
    return currentState && currentState !== "unknown" ? currentState : "active";
  });

  useEffect(() => {
    const subscription = AppState.addEventListener("change", setAppState);
    return () => subscription.remove();
  }, []);

  if (!request) return null;

  const localize = (value: NativeDialogText) =>
    isMessageDescriptor(value) ? formatMessage(value) : value;
  const details = request.scrollableDetails;

  // A native dialog's view is only a presentation anchor. Its measured
  // size must not shrink the app's navigator while the dialog is open.
  return (
    <View
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      testID="native-dialog-overlay"
    >
      <NativeDialogRenderer
        key={request.id}
        request={{
          ...request,
          title: localize(request.title),
          message:
            request.message != null ? localize(request.message) : undefined,
          confirmLabel:
            request.confirmLabel != null
              ? localize(request.confirmLabel)
              : t("common:actions.ok"),
          cancelLabel:
            request.kind === "confirm"
              ? request.cancelLabel != null
                ? localize(request.cancelLabel)
                : t("common:actions.cancel")
              : undefined,
          scrollableDetails: details
            ? {
                content: details.content,
                actionLabel: localize(details.actionLabel),
                title: localize(details.title),
              }
            : undefined,
          iosDetails: request.iosDetails
            ? {
                ...request.iosDetails,
                closeLabel:
                  request.iosDetails.closeLabel ?? t("common:actions.close"),
              }
            : undefined,
        }}
        visible={appState === "active"}
        onResolve={(confirmed) => resolveNativeDialog(request.id, confirmed)}
      />
    </View>
  );
}
