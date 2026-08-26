import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, type AppStateStatus } from "react-native";

import { NativeDialogRenderer } from "./NativeDialogRenderer";
import {
  getActiveNativeDialog,
  resolveNativeDialog,
  subscribeToNativeDialogs,
} from "./nativeDialog";

export function NativeDialogHost() {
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
      request={request}
      visible={appState === "active"}
      onResolve={(confirmed) => resolveNativeDialog(request.id, confirmed)}
    />
  );
}
