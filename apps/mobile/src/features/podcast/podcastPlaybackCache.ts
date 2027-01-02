import { authService } from "@noquitlingo/api";
import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

import {
  bindMedia3PlaybackCacheOwner,
  clearMedia3PodcastPlaybackCache,
  getMedia3PodcastPlaybackCacheInfo,
  getMedia3PlaybackCacheGeneration,
} from "./media3Audio";

export type PodcastPlaybackCacheInfo = {
  available: boolean;
  sizeBytes: number;
  maxSizeBytes: number;
  cleared?: boolean;
  error?: string;
};

type IosPlaybackCacheModule = {
  bindPodcastPlaybackCacheOwner?: (scope: string | null) => string;
  getPodcastPlaybackCacheInfo?: () => Promise<PodcastPlaybackCacheInfo>;
  clearPodcastPlaybackCache?: () => Promise<PodcastPlaybackCacheInfo>;
};

const unavailable: PodcastPlaybackCacheInfo = {
  available: false,
  sizeBytes: 0,
  maxSizeBytes: 0,
};

const iosCache =
  Platform.OS === "ios" && typeof requireOptionalNativeModule === "function"
    ? requireOptionalNativeModule<IosPlaybackCacheModule>("ExpoAudio")
    : null;
let iosOwner: {
  scope: string;
  generation: string;
  isCurrent: () => boolean;
} | null = null;

export function supportsIosPodcastPlaybackCache() {
  return Boolean(
    iosCache?.bindPodcastPlaybackCacheOwner &&
    iosCache.getPodcastPlaybackCacheInfo &&
    iosCache.clearPodcastPlaybackCache,
  );
}

export function bindPodcastPlaybackCacheOwner(scope: string | null) {
  bindMedia3PlaybackCacheOwner(scope);
  if (!iosCache?.bindPodcastPlaybackCacheOwner) return;
  if (scope === iosOwner?.scope && iosOwner.isCurrent()) return;
  iosOwner = null;
  try {
    const generation = iosCache.bindPodcastPlaybackCacheOwner(scope);
    if (scope && generation) {
      iosOwner = {
        generation,
        scope,
        isCurrent: authService.captureRuntimeGuard(),
      };
    }
  } catch {
    // No native owner receipt: stream without admitting cache reads or writes.
  }
}

export function getIosPodcastCacheSource(
  scope: string | null | undefined,
  episodeId: number,
  kind: "direct" | "proxy" | undefined,
) {
  if (kind && iosOwner && iosOwner.scope === scope && iosOwner.isCurrent()) {
    return {
      ownerGeneration: iosOwner.generation,
      episodeId: String(episodeId),
      proxy: kind === "proxy",
    };
  }
  return undefined;
}

/** Cache the inline player's own buffered ranges, not a second download.
 * Explicit files, unbound owners and older binaries keep ordinary playback. */
export function intensivePodcastSource(
  uri: string,
  episodeId: string,
  scope: string | null,
) {
  if (
    !scope ||
    !/^https?:\/\//i.test(uri) ||
    scope !== authService.getSessionScope()
  )
    return { uri };
  if (Platform.OS === "android") {
    const generation = getMedia3PlaybackCacheGeneration(scope);
    if (generation != null)
      return {
        uri,
        podcastEpisodeId: episodeId,
        podcastCacheGeneration: generation,
      };
  } else if (Platform.OS === "ios") {
    const proxy =
      uri.split(/[?#]/, 1)[0] ===
      `${authService.getBaseUrl()}/api/podcast/episode/${episodeId}/download`;
    const podcastCache = getIosPodcastCacheSource(
      scope,
      Number(episodeId),
      proxy ? "proxy" : "direct",
    );
    if (podcastCache) return { uri, podcastCache };
  }
  return { uri };
}

export async function getPodcastPlaybackCacheInfo() {
  if (Platform.OS === "ios") {
    return (await iosCache?.getPodcastPlaybackCacheInfo?.()) ?? unavailable;
  }
  return getMedia3PodcastPlaybackCacheInfo();
}

export async function clearPodcastPlaybackCache() {
  if (Platform.OS === "ios") {
    return (await iosCache?.clearPodcastPlaybackCache?.()) ?? unavailable;
  }
  return clearMedia3PodcastPlaybackCache();
}
