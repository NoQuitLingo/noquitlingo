import { AppState } from "react-native";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { useAuthStore } from "@noquitlingo/store";

let refreshConnectivity: (() => void) | undefined;
let wifi: AbortController | undefined;
const wifiRecoveryListeners = new Set<() => void>();

// The iOS Expo Network patch includes path cost in both snapshots and events.
// Other platforms and older native shells only expose the standard fields.
type MobileNetworkState = import("expo-network").NetworkState & {
  isExpensive?: boolean;
  isConstrained?: boolean;
};

/** A local server may become reachable on Wi-Fi without an offline → online edge. */
export function subscribeMobileWifiRecovery(listener: () => void) {
  wifiRecoveryListeners.add(listener);
  return () => {
    wifiRecoveryListeners.delete(listener);
  };
}

/** Only explicit, current Wi-Fi evidence permits speculative transfers. */
export function mobileWifiSignal() {
  return wifi?.signal;
}

function clearWifi() {
  wifi?.abort();
  wifi = undefined;
}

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
    } else clearWifi();
    focusManager.setFocused(state === "active");
  });
  // Lazy native loading keeps an old development shell functional until rebuilt.
  void import("expo-network")
    .then((network) => {
      if (disposed) return;
      const update = (state: MobileNetworkState) => {
        if (disposed) return;
        const wasOnline = onlineManager.isOnline();
        if (
          state.isConnected === true &&
          state.type === network.NetworkStateType.WIFI &&
          state.isInternetReachable !== false &&
          !state.isExpensive &&
          !state.isConstrained &&
          AppState.currentState === "active"
        ) {
          if (!wifi) {
            wifi = new AbortController();
            // A real offline → online edge already reaches onlineManager subscribers.
            if (wasOnline) wifiRecoveryListeners.forEach((notify) => notify());
          }
        } else clearWifi();
        // A local/self-host server may work without Android's public Internet
        // validation. Only an explicitly disconnected interface pauses requests.
        const online = state.isConnected !== false;
        if (online && !wasOnline) verify();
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
    clearWifi();
    appState.remove();
    removeNetwork?.();
    if (refreshConnectivity === refresh) refreshConnectivity = undefined;
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
  };
}
