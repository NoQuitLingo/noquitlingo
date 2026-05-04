import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

import type {
  MobileLiveCaptionAudioInput,
  MobileLiveCaptionAudioSample,
  MobileLiveCaptionPcm16Chunk,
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
  channelCount?: number;
  channels?: Array<{ frames?: number[] }>;
  mediaEndTime?: number;
  mediaStartTime?: number;
  pcm16Base64?: string;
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

function normalizeSample(event: NativeAudioSampleEvent): MobileLiveCaptionAudioInput {
  if (typeof event.pcm16Base64 === "string") {
    return {
      channelCount: 1,
      mediaEndTime:
        typeof event.mediaEndTime === "number" && Number.isFinite(event.mediaEndTime)
          ? event.mediaEndTime
          : undefined,
      mediaStartTime:
        typeof event.mediaStartTime === "number" && Number.isFinite(event.mediaStartTime)
          ? event.mediaStartTime
          : undefined,
      pcm16Base64: event.pcm16Base64,
      sampleRate: 16000,
    } satisfies MobileLiveCaptionPcm16Chunk;
  }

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
  listener: (sample: MobileLiveCaptionAudioInput) => void,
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
