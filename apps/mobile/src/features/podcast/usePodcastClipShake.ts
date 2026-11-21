import { useEffect, useRef, useState } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import type { PodcastClipShakeStrength } from "@lumoralingo/shared";
import { createPodcastClipShakeDetector } from "./podcastClipShakeDetector";

const SAMPLE_INTERVAL_MS = 32;
const SHAKE_COOLDOWN_MS = 1800;

export function usePodcastClipShake(
  enabled: boolean,
  strength: PodcastClipShakeStrength,
  onShake: (isListening: () => boolean) => void,
) {
  const lastShakeAt = useRef(-Infinity);
  const [sensorAvailable, setSensorAvailable] = useState<boolean | null>(null);
  const native = Platform.OS === "android" || Platform.OS === "ios";

  useEffect(() => {
    if (!enabled || !native) return;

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

      const start = async () => {
        const { Accelerometer } = await import("expo-sensors");
        if (!isListening()) return;
        const available = await Accelerometer.isAvailableAsync();
        if (!isListening()) return;
        if (!available) {
          setSensorAvailable(false);
          return;
        }
        const detectShake = createPodcastClipShakeDetector(strength);
        Accelerometer.setUpdateInterval(SAMPLE_INTERVAL_MS);
        subscription = Accelerometer.addListener((measurement) => {
          if (!isListening() || !detectShake(measurement)) return;
          const now = performance.now();
          if (now - lastShakeAt.current < SHAKE_COOLDOWN_MS) return;
          lastShakeAt.current = now;
          onShake(isListening);
        });
        setSensorAvailable(true);
      };
      // Some development clients do not bundle a sensor module.
      void start().catch(() => {
        if (isListening()) setSensorAvailable(false);
      });
    };

    const appState = AppState.addEventListener("change", update);
    update(AppState.currentState);
    return () => {
      appState.remove();
      stop();
    };
  }, [enabled, native, onShake, strength]);

  return native ? sensorAvailable : false;
}
