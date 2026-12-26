import { useSyncExternalStore } from "react";
import type { PodcastDevicePreferences } from "../../../desktop/src/shared/podcastTranscription";

export type { PodcastDevicePreferences };

// Device choices are deliberately not part of the synced user settings.
const storageKey = "noquitlingo.podcast.transcription.v1";
const defaults: PodcastDevicePreferences = {
  provider: "cloud",
  model: "nano",
  hardware: "auto",
};
const unavailable: PodcastDevicePreferences = {
  ...defaults,
  provider: "device",
  hardware: "unavailable",
};
const listeners = new Set<() => void>();
let previous: string | null = null;
let snapshot = defaults;

export function getPodcastDevicePreferences(): PodcastDevicePreferences {
  if (
    typeof window === "undefined" ||
    !window.noQuitLingoDesktop?.podcastTranscription
  )
    return defaults;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === previous) return snapshot;
    const value: PodcastDevicePreferences =
      raw === null ? defaults : JSON.parse(raw);
    if (
      (value.provider === "cloud" || value.provider === "device") &&
      (value.model === "nano" || value.model === "full") &&
      typeof value.hardware === "string" &&
      value.hardware.length > 0 &&
      value.hardware.length <= 128
    ) {
      snapshot = value;
      previous = raw;
      return snapshot;
    }
  } catch {
    // An unreadable preference must not turn a local request into a server job.
  }
  return unavailable;
}

export function setPodcastDevicePreferences(
  patch: Partial<PodcastDevicePreferences>,
) {
  const value = { ...getPodcastDevicePreferences(), ...patch };
  window.localStorage.setItem(storageKey, JSON.stringify(value));
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePodcastDevicePreferences() {
  return useSyncExternalStore(
    subscribe,
    getPodcastDevicePreferences,
    () => defaults,
  );
}
