import { useEffect, useState } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import type { PodcastClipShakeStrength } from "@lumoralingo/shared";
import { createPodcastClipShakeDetector } from "./podcastClipShakeDetector";

// Expo's Android throttle uses elapsed > interval. Leave margin below the
// patched subscription's nominal 20 ms cadence so it doesn't skip samples.
const SAMPLE_INTERVAL_MS = 16;
const SHAKE_COOLDOWN_MS = 1800;

export function usePodcastClipShake(
  enabled: boolean,
  strength: PodcastClipShakeStrength,
  onShake: (isListening: () => boolean) => void,
  onUnavailable?: () => void,
) {
  const [sensorAvailable, setSensorAvailable] = useState<boolean | null>(null);
  const native = Platform.OS === "android" || Platform.OS === "ios";

  useEffect(() => {
    if (!enabled || !native) return;

    // A successful preview at one level must not block testing the next level.
    let lastShakeAt = -Infinity;
    let generation = 0;
    let subscription: { remove(): void } | undefined;
    const stop = () => {
      generation += 1;
      subscription?.remove();
      subscription = undefined;
    };
    const update = (state: AppStateStatus) => {
      stop();
      if (state !== "active") return;
      const current = generation;
      const isListening = () =>
        generation === current && AppState.currentState === "active";

      const unavailable = () => {
        if (!isListening()) return;
        setSensorAvailable(false);
        onUnavailable?.();
      };
      const start = async () => {
        const { Accelerometer } = await import("expo-sensors");
        if (!isListening()) return;
        const available = await Accelerometer.isAvailableAsync();
        if (!isListening()) return;
        if (!available) return unavailable();
        const detectShake = createPodcastClipShakeDetector(strength);
        Accelerometer.setUpdateInterval(SAMPLE_INTERVAL_MS);
        subscription = Accelerometer.addListener((measurement) => {
          if (!isListening() || !detectShake(measurement)) return;
          const now = performance.now();
          if (now - lastShakeAt < SHAKE_COOLDOWN_MS) return;
          lastShakeAt = now;
          onShake(isListening);
        });
        setSensorAvailable(true);
      };
      // Some development clients do not bundle a sensor module.
      void start().catch(unavailable);
    };

    const appState = AppState.addEventListener("change", update);
    update(AppState.currentState);
    return () => {
      appState.remove();
      stop();
    };
  }, [enabled, native, onShake, onUnavailable, strength]);

  return native ? sensorAvailable : false;
}
