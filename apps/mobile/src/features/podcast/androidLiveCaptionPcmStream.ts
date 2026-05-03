import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

import type {
  MobileLiveCaptionAudioSample,
  MobileLiveCaptionSampleSubscription,
} from "./mobileLiveCaptionController";

const NATIVE_MODULE_NAME = "LumoraLivePcm";
const AUDIO_SAMPLE_EVENT = "onAudioSample";

export type AndroidLiveCaptionPcmStreamOptions = {
  isPlaying: boolean;
  playbackRate: number;
  startPositionSeconds: number;
  uri: string;
};

type EventSubscription = { remove: () => void };

type NativeAudioSampleEvent = {
  channels?: Array<{ frames?: number[] }>;
  frames?: number[];
  sampleRate?: number;
  timestamp?: number;
};

type LumoraLivePcmNativeModule = {
  addListener: (
    eventName: typeof AUDIO_SAMPLE_EVENT,
    listener: (event: NativeAudioSampleEvent) => void,
  ) => EventSubscription;
  isAvailable?: () => boolean;
  pause?: () => void;
  resume?: () => void;
  seekTo?: (seconds: number) => void;
  setPlaybackRate?: (rate: number) => void;
  start: (options: AndroidLiveCaptionPcmStreamOptions) => Promise<void> | void;
  stop: () => Promise<void> | void;
};

const nativeModule =
  Platform.OS === "android"
    ? requireOptionalNativeModule<LumoraLivePcmNativeModule>(NATIVE_MODULE_NAME)
    : null;

function normalizeSample(
  event: NativeAudioSampleEvent,
): MobileLiveCaptionAudioSample {
  const channels =
    event.channels
      ?.map((channel) => ({
        frames: Array.isArray(channel.frames) ? channel.frames : [],
      }))
      .filter((channel) => channel.frames.length > 0) ?? [];
  const fallbackFrames = Array.isArray(event.frames) ? event.frames : [];

  return {
    channels: channels.length ? channels : [{ frames: fallbackFrames }],
    sampleRate: event.sampleRate,
    timestamp:
      typeof event.timestamp === "number" && Number.isFinite(event.timestamp)
        ? event.timestamp
        : 0,
  };
}

export function isAndroidLiveCaptionPcmStreamAvailable(): boolean {
  if (Platform.OS !== "android" || !nativeModule) return false;
  try {
    return nativeModule.isAvailable?.() !== false;
  } catch {
    return false;
  }
}

export async function startAndroidLiveCaptionPcmStream(
  options: AndroidLiveCaptionPcmStreamOptions,
  listener: (sample: MobileLiveCaptionAudioSample) => void,
): Promise<MobileLiveCaptionSampleSubscription | null> {
  if (!isAndroidLiveCaptionPcmStreamAvailable() || !nativeModule) return null;

  const eventSubscription = nativeModule.addListener(AUDIO_SAMPLE_EVENT, (event) => {
    listener(normalizeSample(event));
  });

  try {
    await nativeModule.start(options);
  } catch {
    eventSubscription.remove();
    try {
      await nativeModule.stop();
    } catch {
      // Ignore native cleanup failures after startup errors.
    }
    return null;
  }

  let removed = false;
  return {
    pause: () => nativeModule.pause?.(),
    remove: () => {
      if (removed) return;
      removed = true;
      eventSubscription.remove();
      void nativeModule.stop();
    },
    resume: () => nativeModule.resume?.(),
    seek: (seconds) => nativeModule.seekTo?.(seconds),
    setPlaybackRate: (rate) => nativeModule.setPlaybackRate?.(rate),
  };
}
