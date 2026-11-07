import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { isMessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { NativeDialogRenderer } from "./NativeDialogRenderer";
import {
  getActiveNativeDialog,
  resolveNativeDialog,
  subscribeToNativeDialogs,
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

  return (
    <NativeDialogRenderer
      key={request.id}
      request={{
        ...request,
        title: isMessageDescriptor(request.title)
          ? formatMessage(request.title)
          : request.title,
        message: isMessageDescriptor(request.message)
          ? formatMessage(request.message)
          : request.message,
        confirmLabel: isMessageDescriptor(request.confirmLabel)
          ? formatMessage(request.confirmLabel)
          : (request.confirmLabel ?? t("common:actions.ok")),
        cancelLabel:
          request.kind === "confirm"
            ? isMessageDescriptor(request.cancelLabel)
              ? formatMessage(request.cancelLabel)
              : (request.cancelLabel ?? t("common:actions.cancel"))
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
  );
}
