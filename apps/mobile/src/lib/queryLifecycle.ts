import { AppState } from "react-native";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { useAuthStore } from "@lumoralingo/store";

/** One app-level focus/connectivity owner, not a listener per screen. */
export function startMobileQueryLifecycle() {
  let disposed = false;
  let lastVerification = 0;
  let removeNetwork: (() => void) | undefined;
  const verify = () => {
    const state = useAuthStore.getState();
    if (!state.isInitialized) return;
    const expired =
      state.displayUntil !== null && state.displayUntil <= Date.now();
    if (!expired && Date.now() - lastVerification < 30_000) return;
    lastVerification = Date.now();
    // refreshUser checks absolute lease expiry synchronously before networking.
    void useAuthStore.getState().refreshUser();
  };
  focusManager.setFocused(AppState.currentState === "active");
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") verify();
    focusManager.setFocused(state === "active");
  });
  // Lazy native loading keeps an old development shell functional until rebuilt.
  void import("expo-network")
    .then(async (network) => {
      if (disposed) return;
      let sawEvent = false;
      const update = (state: { isConnected?: boolean }) => {
        if (disposed) return;
        // A local/self-host server may work without Android's public Internet
        // validation. Only an explicitly disconnected interface pauses requests.
        const online = state.isConnected !== false;
        if (online && !onlineManager.isOnline()) verify();
        onlineManager.setOnline(online);
      };
      const subscription = network.addNetworkStateListener((state) => {
        sawEvent = true;
        update(state);
      });
      removeNetwork = () => subscription.remove();
      const initial = await network.getNetworkStateAsync();
      if (!sawEvent) update(initial);
    })
    .catch(() => undefined);
  return () => {
    disposed = true;
    appState.remove();
    removeNetwork?.();
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
  };
}
