import { AppState } from "react-native";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { useAuthStore } from "@lumoralingo/store";

let refreshConnectivity: (() => void) | undefined;

/** Retry must also repair a stale offline snapshot, not just queue another read. */
export function refreshMobileQueryConnectivity() {
  refreshConnectivity?.();
}

/** One app-level focus/connectivity owner, not a listener per screen. */
export function startMobileQueryLifecycle() {
  let disposed = false;
  let lastVerification = 0;
  let networkRevision = 0;
  let removeNetwork: (() => void) | undefined;
  let readNetwork: (() => void) | undefined;
  const refresh = () => readNetwork?.();
  refreshConnectivity = refresh;
  const verify = () => {
    const state = useAuthStore.getState();
    // A sign-in already resolving its owner must publish before a foreground refresh.
    if (!state.isInitialized || state.isLoading) return;
    const expired =
      state.displayUntil !== null && state.displayUntil <= Date.now();
    if (!expired && Date.now() - lastVerification < 30_000) return;
    lastVerification = Date.now();
    // refreshUser checks absolute lease expiry synchronously before networking.
    void useAuthStore.getState().refreshUser();
  };
  focusManager.setFocused(AppState.currentState === "active");
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") {
      verify();
      // Native reconnect events may be missed while Android suspends JS.
      refresh();
    }
    focusManager.setFocused(state === "active");
  });
  // Lazy native loading keeps an old development shell functional until rebuilt.
  void import("expo-network")
    .then((network) => {
      if (disposed) return;
      const update = (state: { isConnected?: boolean }) => {
        if (disposed) return;
        // A local/self-host server may work without Android's public Internet
        // validation. Only an explicitly disconnected interface pauses requests.
        const online = state.isConnected !== false;
        if (online && !onlineManager.isOnline()) verify();
        onlineManager.setOnline(online);
      };
      readNetwork = () => {
        const revision = ++networkRevision;
        void network.getNetworkStateAsync().then(
          (state) => {
            // Neither a delayed initial/foreground read nor an older retry may
            // replace a newer native event/read (including after teardown).
            if (!disposed && revision === networkRevision) update(state);
          },
          () => undefined,
        );
      };
      const subscription = network.addNetworkStateListener((state) => {
        networkRevision++;
        update(state);
      });
      removeNetwork = () => subscription.remove();
      refresh();
    })
    .catch(() => undefined);
  return () => {
    disposed = true;
    appState.remove();
    removeNetwork?.();
    if (refreshConnectivity === refresh) refreshConnectivity = undefined;
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
  };
}
