import {
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  AppState,
  type AppStateStatus,
  Platform,
  StyleSheet,
  View,
} from "react-native";
import { useIsFocused } from "expo-router";
import { NavigationContext } from "expo-router/react-navigation";
import { isMessageDescriptor } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";

import { ConfirmationSheet } from "./ConfirmationSheet";
import { NativeDialogRenderer } from "./NativeDialogRenderer";
import {
  getActiveNativeDialog,
  resolveNativeDialog,
  subscribeToNativeDialogs,
  type NativeDialogText,
} from "./nativeDialog";

// A root SwiftUI / Compose anchor cannot present over a separate native
// modal window. Only the top foreground modal may host the shared dialog queue.
const modalHosts = new Set<symbol>();
const listeners = new Set<() => void>();
const publish = () => listeners.forEach((fn) => fn());
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const topHost = () => Array.from(modalHosts).at(-1);
export function NativeDialogHost({ modal = false }: { modal?: boolean }) {
  const navigation = useContext(NavigationContext);
  // A pushed screen can detach a native modal without unmounting its React
  // tree. Leave the sheet intact, but release its claim on new dialogs.
  return modal && navigation ? (
    <FocusedModalHost />
  ) : (
    <DialogPresenter modal={modal} />
  );
}

function FocusedModalHost() {
  return useIsFocused() ? <DialogPresenter modal /> : null;
}

function DialogPresenter({ modal }: { modal: boolean }) {
  const [id] = useState(() => Symbol());
  useLayoutEffect(() => {
    if (!modal) return;
    modalHosts.add(id);
    publish();
    return () => {
      modalHosts.delete(id);
      publish();
    };
  }, [id, modal]);
  const host = useSyncExternalStore(subscribe, topHost, topHost);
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

  if (!request || host !== (modal ? id : undefined)) return null;
  // Leave secure fields, detailed handoffs and informational alerts with the
  // existing renderer. Only ordinary mobile confirmations use a sheet.
  const showSheet =
    (Platform.OS === "ios" || Platform.OS === "android") &&
    request.kind === "confirm" &&
    !request.scrollableDetails &&
    !request.iosDetails;
  // Do not present sheets in the background or retain a secure draft there.
  if (appState !== "active" && (showSheet || request.kind === "secure-prompt"))
    return null;

  const localize = (value: NativeDialogText) =>
    isMessageDescriptor(value) ? formatMessage(value) : value;
  const details = request.scrollableDetails;
  const title = localize(request.title);
  const message =
    request.message != null ? localize(request.message) : undefined;
  const confirmLabel =
    request.confirmLabel != null
      ? localize(request.confirmLabel)
      : t("common:actions.ok");
  const cancelLabel =
    request.cancelLabel != null
      ? localize(request.cancelLabel)
      : t("common:actions.cancel");

  // A native dialog's view is only a presentation anchor. Its measured
  // size must not shrink the app's navigator while the dialog is open.
  return (
    <View
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      testID="native-dialog-overlay"
    >
      {showSheet ? (
        <ConfirmationSheet
          key={request.id}
          title={title}
          message={message}
          confirmLabel={confirmLabel}
          cancelLabel={cancelLabel}
          destructive={request.role === "destructive"}
          cover={request.coverUri ? { uri: request.coverUri } : undefined}
          coverFallbackUris={request.coverFallbackUris}
          squareCover
          onConfirm={() => resolveNativeDialog(request.id, true)}
          onCancel={() => resolveNativeDialog(request.id, false)}
        />
      ) : (
        <NativeDialogRenderer
          key={request.id}
          request={{
            ...request,
            title,
            message,
            confirmLabel,
            cancelLabel: request.kind === "alert" ? undefined : cancelLabel,
            input: request.input
              ? { ...request.input, label: localize(request.input.label) }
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
          onResolve={(result) => resolveNativeDialog(request.id, result)}
        />
      )}
    </View>
  );
}
