import { useEffect } from "react";
import { AppState } from "react-native";
import { onlineManager } from "@tanstack/react-query";
import {
  useAuthStore,
  useSettingsStore,
  waitForSettingsStoreHydration,
} from "@lumoralingo/store";
import { nativeNanoPreparation } from "./NanoSpeechService";

/** Optional app-lived preparation. No route, splash, playback, or microphone owns it. */
export function NanoPreparationHost() {
  const admitted = useAuthStore(
    (state) => state.isInitialized && Boolean(state.user),
  );
  const source = useSettingsStore((state) => state.lookupPronunciationSource);
  useEffect(() => {
    if (!admitted || source !== "client") return;
    let retired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (retry = false) => {
      if (AppState.currentState !== "active") return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        void waitForSettingsStoreHydration().then(() => {
          if (
            retired ||
            AppState.currentState !== "active" ||
            useSettingsStore.getState().lookupPronunciationSource !==
              "client" ||
            !useAuthStore.getState().isInitialized ||
            !useAuthStore.getState().user
          )
            return;
          return retry
            ? nativeNanoPreparation.retry()
            : nativeNanoPreparation.ensure();
        });
      }, 0);
    };
    schedule();
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") schedule(true);
    });
    const unsubscribe = onlineManager.subscribe((online) => {
      if (online) schedule(true);
    });
    return () => {
      retired = true;
      clearTimeout(timer);
      appState.remove();
      unsubscribe();
    };
  }, [admitted, source]);
  return null;
}
