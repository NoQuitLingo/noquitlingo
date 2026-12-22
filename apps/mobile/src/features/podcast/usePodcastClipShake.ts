import { useEffect, useState } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import type { PodcastClipShakeStrength } from "@noquitlingo/shared";
import { createPodcastClipShakeDetector } from "./podcastClipShakeDetector";

// Expo's Android throttle uses elapsed > interval. Leave margin below the
// patched subscription's nominal 20 ms cadence so it doesn't skip samples.
const SAMPLE_INTERVAL_MS = 16;
const SHAKE_COOLDOWN_MS = 1800;
const STARTUP_TIMEOUT_MS = 750;
// A registered listener may stay silent for several seconds on foreground
// return. This is a retry deadline, not an estimate of when motion will arrive.
const FIRST_SAMPLE_GRACE_MS = 8_000;

const SLOW_RESUME_MS = 2_000;
const RELATED_SHAKE_WINDOW_MS = 10_000;
export type ShakeResumeDelay = { seconds: number; expiresAt: number };

type Resume = {
  at: number;
  first?: { at: number; stamp: number };
};

export function usePodcastClipShake(
  enabled: boolean,
  strength: PodcastClipShakeStrength,
  onShake: (isListening: () => boolean, delay?: ShakeResumeDelay) => void,
  onUnavailable?: () => void,
  listeningKey?: string | null,
) {
  const [sensorAvailable, setSensorAvailable] = useState<boolean | null>(null);
  const native = Platform.OS === "android" || Platform.OS === "ios";

  useEffect(() => {
    if (!enabled || !native) return;

    // A successful preview at one level must not block testing the next level.
    let lastShakeAt = -Infinity;
    let generation = 0;
    let lastStamp = -Infinity;
    let resume: Resume | undefined;
    let appState = AppState.currentState;
    let hasBeenActive = false;
    let sawBackground = false;
    let subscription: { remove(): void } | undefined;
    let provenSensor: typeof import("expo-sensors").Accelerometer | undefined;
    let firstSampleTimer: ReturnType<typeof setTimeout> | undefined;
    const clearDeadline = () => {
      clearTimeout(firstSampleTimer);
      firstSampleTimer = undefined;
    };
    const stop = () => {
      generation += 1;
      clearDeadline();
      subscription?.remove();
      subscription = undefined;
    };
    const listen = (canRetry: boolean) => {
      stop();
      const current = generation;
      const isListening = () =>
        generation === current && AppState.currentState === "active";

      let receivedSample = false;
      const unavailable = () => {
        if (!isListening() || firstSampleTimer === undefined) return;
        clearDeadline();
        setSensorAvailable(false);
        onUnavailable?.();
      };
      const onTimeout = () => {
        if (!isListening() || receivedSample) return;
        provenSensor = undefined;
        if (canRetry) listen(false);
        else unavailable();
      };
      firstSampleTimer = setTimeout(onTimeout, STARTUP_TIMEOUT_MS);

      // Leave the first deadline armed even on a failed availability probe or
      // missing native module. Report a definite failure on the last attempt.
      const failedToStart = () => {
        if (!canRetry) unavailable();
      };
      const start = async () => {
        // Reattach immediately on foreground return if this sensor delivered
        // readings before lock. A fresh async probe can miss the whole gesture.
        const sensor =
          provenSensor ?? (await import("expo-sensors")).Accelerometer;
        if (!isListening()) return;
        if (!provenSensor && !(await sensor.isAvailableAsync()))
          return failedToStart();
        if (!isListening()) return;
        const detectShake = createPodcastClipShakeDetector(strength);
        sensor.setUpdateInterval(SAMPLE_INTERVAL_MS);
        subscription = sensor.addListener((measurement) => {
          if (!isListening()) return;
          const now = performance.now();
          const stamp = measurement.timestamp * 1000;
          if (stamp <= lastStamp) return;
          lastStamp = stamp;
          if (resume) {
            // A reattached listener can replay a last-known reading. If the
            // sensor interval exceeds the whole foreground visit, the earlier
            // reading predates our return. Compare intervals, not clock origins;
            // allow one sample of timestamp jitter before replacing the first.
            if (
              !resume.first ||
              stamp - resume.first.stamp > now - resume.at + SAMPLE_INTERVAL_MS
            ) {
              resume.first = { at: now, stamp };
            }
          }
          if (!receivedSample) {
            receivedSample = true;
            clearDeadline();
            provenSensor = sensor;
            setSensorAvailable(true);
          }
          if (!detectShake(measurement)) return;
          if (now - lastShakeAt < SHAKE_COOLDOWN_MS) return;
          lastShakeAt = now;
          const wait = resume?.first ? resume.first.at - resume.at : 0;
          const expiresAt = (resume?.first?.at ?? 0) + RELATED_SHAKE_WINDOW_MS;
          onShake(
            isListening,
            wait > SLOW_RESUME_MS && now <= expiresAt
              ? { seconds: Math.round(wait / 1000), expiresAt }
              : undefined,
          );
        });
        if (
          (Platform.OS === "android" || resume) &&
          firstSampleTimer !== undefined
        ) {
          clearTimeout(firstSampleTimer);
          firstSampleTimer = setTimeout(onTimeout, FIRST_SAMPLE_GRACE_MS);
        }
      };
      void start().catch(failedToStart);
    };
    const activate = () => {
      resume = sawBackground ? { at: performance.now() } : undefined;
      hasBeenActive = true;
      sawBackground = false;
      setSensorAvailable(null);
      listen(true);
    };
    const update = (state: AppStateStatus) => {
      if (state === appState) return;
      appState = state;
      if (state === "active") return activate();
      if (state === "background" && hasBeenActive) sawBackground = true;
      resume = undefined;
      stop();
    };

    const listener = AppState.addEventListener("change", update);
    if (appState === "active") activate();
    return () => {
      listener.remove();
      stop();
    };
  }, [enabled, native, onShake, onUnavailable, strength, listeningKey]);

  return native ? sensorAvailable : false;
}
