import { useSyncExternalStore } from "react";
import type {
  PodcastDevicePreferences,
  PodcastModelId,
} from "../../../desktop/src/shared/podcastTranscription";

export type { PodcastDevicePreferences };

export const podcastModelNames = {
  nano: "Cohere Transcribe 2.0 Nano",
  full: "Cohere Transcribe 2.0",
  "faster-whisper-large-v3": "Faster Whisper large-v3",
  "fun-asr-nano-2512": "Fun-ASR-Nano-2512",
  "qwen3-asr-1.7b": "Qwen3-ASR 1.7B + Qwen3 Forced Aligner 0.6B",
} satisfies Record<PodcastModelId, string>;

// Device choices are deliberately not part of the synced user settings.
const storageKey = "noquitlingo.podcast.transcription.v1";
const defaults: PodcastDevicePreferences = {
  provider: "cloud",
  model: "nano",
  hardware: "auto",
};
const unavailable: PodcastDevicePreferences = {
  model: null,
  provider: "device",
  hardware: "unavailable",
};
const listeners = new Set<() => void>();
let previous: string | null = null;
let snapshot = defaults;

export function getPodcastDevicePreferences(): PodcastDevicePreferences {
  if (typeof window === "undefined" || !window.noQuitLingoDesktop)
    return defaults;
  // A missing worker or bridge must not turn a saved device choice into Cloud.
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw === previous) return snapshot;
    const value: PodcastDevicePreferences =
      raw === null ? defaults : JSON.parse(raw);
    if (
      (value.provider === "cloud" || value.provider === "device") &&
      typeof value.hardware === "string" &&
      value.hardware.length > 0 &&
      value.hardware.length <= 128
    ) {
      snapshot =
        typeof value.model === "string" &&
        Object.hasOwn(podcastModelNames, value.model)
          ? value
          : { ...value, model: null };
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
