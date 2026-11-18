import { useEffect, useRef } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import type { AccelerometerMeasurement } from "expo-sensors";

const SAMPLE_INTERVAL_MS = 32;
const MIN_PULSE_G = 1.15;
const SHAKE_WINDOW_MS = 650;
const SHAKE_COOLDOWN_MS = 1800;

function createShakeDetector() {
  let gravity: Pick<AccelerometerMeasurement, "x" | "y" | "z"> | undefined;
  let previousPulse: typeof gravity;
  let startedAt = 0;
  let pulseCount = 0;

  return ({ x, y, z, timestamp }: AccelerometerMeasurement) => {
    if (!gravity) {
      gravity = { x, y, z };
      return false;
    }

    // Remove the slowly varying gravity vector, regardless of how the phone is held.
    const pulse = { x: x - gravity.x, y: y - gravity.y, z: z - gravity.z };
    gravity.x += pulse.x * 0.15;
    gravity.y += pulse.y * 0.15;
    gravity.z += pulse.z * 0.15;

    const at = timestamp * 1000;
    const magnitude = Math.hypot(pulse.x, pulse.y, pulse.z);
    if (magnitude < MIN_PULSE_G) return false;

    if (!previousPulse || at - startedAt > SHAKE_WINDOW_MS) {
      startedAt = at;
      previousPulse = pulse;
      pulseCount = 1;
      return false;
    }

    const dot =
      pulse.x * previousPulse.x +
      pulse.y * previousPulse.y +
      pulse.z * previousPulse.z;
    const previousMagnitude = Math.hypot(
      previousPulse.x,
      previousPulse.y,
      previousPulse.z,
    );
    // Three alternating pulses distinguish a shake from a bump and its rebound.
    if (dot > -0.5 * magnitude * previousMagnitude) return false;
    previousPulse = pulse;
    pulseCount += 1;
    if (pulseCount < 3) return false;
    previousPulse = undefined;
    return true;
  };
}

export function usePodcastClipShake(
  enabled: boolean,
  onShake: (isListening: () => boolean) => void,
) {
  const lastShakeAt = useRef(-Infinity);

  useEffect(() => {
    if (!enabled || (Platform.OS !== "android" && Platform.OS !== "ios"))
      return;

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

      void import("expo-sensors")
        .then(async ({ Accelerometer }) => {
          if (
            !isListening() ||
            !(await Accelerometer.isAvailableAsync()) ||
            !isListening()
          ) {
            return;
          }
          const detectShake = createShakeDetector();
          Accelerometer.setUpdateInterval(SAMPLE_INTERVAL_MS);
          subscription = Accelerometer.addListener((measurement) => {
            if (!isListening() || !detectShake(measurement)) return;
            const now = performance.now();
            if (now - lastShakeAt.current < SHAKE_COOLDOWN_MS) return;
            lastShakeAt.current = now;
            onShake(isListening);
          });
        })
        .catch(() => {
          // A client without the native sensor still supports the Clip button.
        });
    };

    const appState = AppState.addEventListener("change", update);
    update(AppState.currentState);
    return () => {
      appState.remove();
      stop();
    };
  }, [enabled, onShake]);
}
