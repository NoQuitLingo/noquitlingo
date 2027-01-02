/**
 * Offline utilities for podcast caching.
 * Uses Cache API for audio storage and IndexedDB for metadata.
 */

import { authService } from "@noquitlingo/api";
import { requirePodcastPlaybackRelay } from "@noquitlingo/shared/local-data";
import { ensurePodcastAudioRelayAllowed } from "@noquitlingo/shared/client-policy";
import {
  assertSecurePodcastAudioUrl,
  InsecurePodcastAudioError,
  isInsecurePodcastAudioError,
} from "@noquitlingo/shared/podcast-media";
import { getPodcastEpisodeOfflineKey } from "./podcastOfflineIdentity";
import {
  buildScopedCacheKey,
  buildScopedCacheName,
  buildScopedStorageKey,
} from "./podcastOfflineScope";
import { authFetch } from "../api/auth";
import { resolveApiUrl } from "./backendEndpoint";
import { reportWebActionFailure } from "./actionFailureReporting";

const PODCAST_AUDIO_CACHE_BASE = "podcast-audio-cache";
const OFFLINE_EPISODES_KEY_BASE = "offline_episodes";

async function openScopedPodcastCache() {
  const cacheName = buildScopedCacheName(PODCAST_AUDIO_CACHE_BASE);
  return caches.open(cacheName);
}

function getScopedOfflineEpisodesStorageKey(): string {
  return buildScopedStorageKey(OFFLINE_EPISODES_KEY_BASE);
}

type ProgressCallback = (received: number, total: number) => void;
type DownloadFetch = (input: string, init?: RequestInit) => Promise<Response>;

interface StorageEstimateResult {
  used: number;
  quota: number;
  usedMB: string;
  quotaMB: string;
}

type PodcastDownloadFailure = Error & {
  code: string;
};

function createPodcastDownloadFailure(
  message: string,
  code: string,
  name = "PodcastDownloadError",
): PodcastDownloadFailure {
  return Object.assign(new Error(message), { code, name });
}

export async function isEpisodeOffline(url: string) {
  try {
    const cache = await openScopedPodcastCache();
    const response = await cache.match(buildScopedCacheKey(url));
    if (!response) return false;

    // Opaque responses are not usable for audio playback — treat as not offline
    if (response.type === "opaque") {
      return false;
    }

    return true;
  } catch (error) {
    reportWebActionFailure(error, {
      operation: "podcast.offline.cache_check",
      severity: "warning",
    });
    return false;
  }
}

export async function getCachedAudioUrl(url: string) {
  const isCurrent = authService.captureRuntimeGuard();
  try {
    const scopedKey = buildScopedCacheKey(url);
    if (!scopedKey) {
      return null;
    }

    const cache = await openScopedPodcastCache();
    const response = await cache.match(scopedKey);
    if (!isCurrent() || !response) return null;

    if (response.type === "opaque") {
      // Opaque responses cannot be read as Blob by JS, and serving them via
      // Service Worker to <audio> elements is unreliable (missing Content-Type,
      // Range request failures). Treat as cache miss so caller falls back to
      // normal network playback which works fine.
      // Clean up the unusable opaque entry
      await cache.delete(scopedKey);
      return null;
    }

    const blob = await response.blob();
    if (!isCurrent()) return null;
    return URL.createObjectURL(blob);
  } catch (error) {
    reportWebActionFailure(error, {
      operation: "podcast.offline.cached_audio_read",
      severity: "warning",
    });
    return null;
  }
}

export async function cacheAudioBlob(
  cacheKey: string,
  blob: Blob,
  contentType?: string,
): Promise<boolean> {
  try {
    const key = buildScopedCacheKey(cacheKey);
    if (!key) {
      return false;
    }

    const cache = await openScopedPodcastCache();
    const response = new Response(blob, {
      headers: {
        "content-length": blob.size.toString(),
        "content-type": contentType || blob.type || "audio/mpeg",
      },
    });
    await cache.put(key, response);
    return true;
  } catch (error) {
    reportWebActionFailure(error, {
      operation: "podcast.offline.audio_cache_write",
      severity: "warning",
    });
    return false;
  }
}

export async function downloadEpisodeForOffline(
  episodeId: number,
  audioUrl: string,
  onProgress?: ProgressCallback,
  signal: AbortSignal | null = null,
  knownFileSize: number | null = null,
  preferBackendAudioProxy = false,
) {
  if (!audioUrl) {
    throw createPodcastDownloadFailure(
      "This episode doesn't have downloadable audio.",
      "audio_source_missing",
    );
  }

  assertSecurePodcastAudioUrl(audioUrl);
  const key = getPodcastEpisodeOfflineKey(episodeId);
  const isCurrent = authService.captureRuntimeGuard();
  if (!key)
    throw createPodcastDownloadFailure(
      "The download account is unavailable.",
      "audio_source_missing",
    );
  const cacheName = buildScopedCacheName(PODCAST_AUDIO_CACHE_BASE);
  const indexKey = getScopedOfflineEpisodesStorageKey();
  const cancelled = () =>
    createPodcastDownloadFailure(
      "Download cancelled.",
      "download_cancelled",
      "AbortError",
    );
  const publish = async (response: Response) => {
    if (!isCurrent() || signal?.aborted) throw cancelled();
    const cache = await caches.open(cacheName);
    if (!isCurrent() || signal?.aborted) throw cancelled();
    await cache.put(key, response);
    // Bytes already committed belong to the initiating account even if switching
    // interrupts publication to the visible download manager.
    updateOfflineIndex(episodeId, indexKey);
    if (!isCurrent() || signal?.aborted) throw cancelled();
  };
  const reportProgress: ProgressCallback | undefined = onProgress
    ? (received, total) => {
        if (isCurrent()) onProgress(received, total);
      }
    : undefined;

  const useBackendAudioProxy = await requirePodcastPlaybackRelay(
    preferBackendAudioProxy,
    ensurePodcastAudioRelayAllowed,
  );
  if (!isCurrent() || signal?.aborted) throw cancelled();

  if (!useBackendAudioProxy) {
    // Direct requests must also pass browser CORS and mixed-content policy.
    let corsSucceeded = false;
    let corsVerified = false;

    try {
      let totalSize = knownFileSize || 0;
      let contentType = "audio/mpeg";

      // 1a: CORS HEAD to get content-length (also verifies CORS support)
      try {
        const headResponse = await fetch(audioUrl, {
          method: "HEAD",
          mode: "cors",
          signal: signal || undefined,
        });
        if (headResponse.ok) {
          corsVerified = true;
          if (!totalSize) {
            const cl = headResponse.headers.get("content-length");
            totalSize = cl ? Number.parseInt(cl, 10) : 0;
          }
          contentType = headResponse.headers.get("content-type") || contentType;
        }
      } catch (headError) {
        if (signal?.aborted) throw headError;
      }

      // 1b: CORS GET probe - many CDNs reject HEAD but accept GET with Range
      if (!corsVerified) {
        try {
          const probeResponse = await fetch(audioUrl, {
            headers: { Range: "bytes=0-0" },
            mode: "cors",
            signal: signal || undefined,
          });
          if (probeResponse.ok || probeResponse.status === 206) {
            corsVerified = true;
            if (!totalSize) {
              const rangeHeader = probeResponse.headers.get("content-range");
              if (rangeHeader) {
                const match = rangeHeader.match(/\/(\d+)/);
                if (match) totalSize = Number.parseInt(match[1], 10);
              }
            }
            contentType =
              probeResponse.headers.get("content-type") || contentType;
          }
        } catch (probeError) {
          if (signal?.aborted) throw probeError;
        }
      }

      // 1c: CORS verified and we have a size -> chunked download from CDN
      if (corsVerified && totalSize > 0) {
        await performChunkedDownload(
          audioUrl,
          publish,
          totalSize,
          contentType,
          reportProgress,
          signal,
        );
        corsSucceeded = true;
      } else if (corsVerified) {
        await performStreamDownload(
          audioUrl,
          publish,
          contentType,
          reportProgress,
          signal,
        );
        corsSucceeded = true;
      }
    } catch (corsError) {
      if (signal?.aborted || !isCurrent()) {
        throw createPodcastDownloadFailure(
          "Download cancelled.",
          "download_cancelled",
          "AbortError",
        );
      }
      reportWebActionFailure(corsError, {
        operation: "podcast.download.direct",
        severity: "warning",
      });
    }

    if (corsSucceeded) return true;

    throw createPodcastDownloadFailure(
      "The episode could not be downloaded directly.",
      "direct_download_failed",
    );
  }

  // Server-routed audio requires both the saved preference and server policy.
  const proxyPath = `/api/podcast/episode/${episodeId}/download`;
  const proxyUrl = resolveApiUrl(proxyPath);

  try {
    const headResponse = await authFetch(proxyUrl, {
      method: "HEAD",
      signal: signal || undefined,
    });

    if (!headResponse.ok) {
      if (
        headResponse.headers.get("X-Podcast-Error-Code") ===
          "insecure_audio_source" ||
        isInsecurePodcastAudioError(await headResponse.json().catch(() => null))
      )
        throw new InsecurePodcastAudioError();
      throw new Error("Podcast download source is unavailable.");
    }
    const cl = headResponse.headers.get("content-length");
    const proxySize = cl ? Number.parseInt(cl, 10) : 0;
    const proxyContentType =
      headResponse.headers.get("content-type") || "audio/mpeg";

    if (proxySize > 0) {
      await performChunkedDownload(
        proxyUrl,
        publish,
        proxySize,
        proxyContentType,
        reportProgress,
        signal,
        authFetch,
      );
    } else {
      await performStreamDownload(
        proxyUrl,
        publish,
        proxyContentType,
        reportProgress,
        signal,
        authFetch,
      );
    }
    return true;
  } catch (proxyError) {
    if (isInsecurePodcastAudioError(proxyError)) throw proxyError;
    if (signal?.aborted || !isCurrent()) {
      throw createPodcastDownloadFailure(
        "Download cancelled.",
        "download_cancelled",
        "AbortError",
      );
    }
    reportWebActionFailure(proxyError, {
      operation: "podcast.download.server_routed",
    });
    throw createPodcastDownloadFailure(
      "The episode couldn't be downloaded. Check your connection and try again.",
      "server_routed_download_failed",
    );
  }
}

/**
 * Stream download without known content-length.
 * Reads a complete body before the initiating scope publishes it.
 */
async function performStreamDownload(
  sourceUrl: string,
  publish: (response: Response) => Promise<void>,
  contentType: string,
  onProgress?: ProgressCallback,
  signal?: AbortSignal | null,
  fetcher: DownloadFetch = fetch,
) {
  const response = await fetcher(sourceUrl, {
    signal: signal || undefined,
  });

  if (!response.ok) {
    if (isInsecurePodcastAudioError(await response.json().catch(() => null)))
      throw new InsecurePodcastAudioError();
    throw new Error(`Stream download failed: ${response.status}`);
  }

  if (onProgress) onProgress(1, 100);

  const blob = await response.blob();
  const cacheResponse = new Response(blob, {
    headers: {
      "content-length": blob.size.toString(),
      "content-type": contentType || blob.type || "audio/mpeg",
    },
  });

  await publish(cacheResponse);
  if (onProgress) onProgress(100, 100);
}

async function performChunkedDownload(
  sourceUrl: string,
  publish: (response: Response) => Promise<void>,
  totalSize: number,
  contentType: string,
  onProgress?: ProgressCallback,
  signal?: AbortSignal | null,
  fetcher: DownloadFetch = fetch,
) {
  const CHUNK_SIZE = 3 * 1024 * 1024;
  const chunks: Blob[] = [];
  let received = 0;

  for (let start = 0; start < totalSize; start += CHUNK_SIZE) {
    if (signal?.aborted) throw new Error("Download aborted");

    const end = Math.min(start + CHUNK_SIZE - 1, totalSize - 1);
    const range = `bytes=${start}-${end}`;

    let chunkData: Blob | null = null;
    let retries = 3;

    while (retries > 0) {
      try {
        const response = await fetcher(sourceUrl, {
          headers: { Range: range },
          signal: signal || undefined,
        });

        if (!response.ok && response.status !== 206) {
          if (
            isInsecurePodcastAudioError(await response.json().catch(() => null))
          )
            throw new InsecurePodcastAudioError();
          throw new Error(`Chunk failed: ${response.status}`);
        }

        chunkData = await response.blob();
        break;
      } catch (error) {
        if (signal?.aborted || isInsecurePodcastAudioError(error)) throw error;
        reportWebActionFailure(error, {
          operation: "podcast.download.chunk_retry",
          severity: "warning",
        });
        retries -= 1;
        if (retries === 0) throw error;
        await new Promise((resolve) =>
          setTimeout(resolve, 1000 * (4 - retries)),
        );
      }
    }

    if (!chunkData) {
      throw new Error("Chunk download failed");
    }

    chunks.push(chunkData);
    received += chunkData.size;
    onProgress?.(received, totalSize);
  }

  const fullBlob = new Blob(chunks, { type: contentType || "audio/mpeg" });
  const cacheResponse = new Response(fullBlob, {
    headers: {
      "content-length": totalSize.toString(),
      "content-type": contentType || "audio/mpeg",
    },
  });

  await publish(cacheResponse);
}

function updateOfflineIndex(episodeId: number, storageKey: string) {
  const offlineEpisodes = JSON.parse(
    localStorage.getItem(storageKey) || "[]",
  ) as number[];
  if (!offlineEpisodes.includes(episodeId)) {
    offlineEpisodes.push(episodeId);
    localStorage.setItem(storageKey, JSON.stringify(offlineEpisodes));
  }
}

export async function removeOfflineEpisode(
  episodeId: number,
  audioUrl: string,
) {
  if (!authService.getSessionScope()) return false;
  // Resolve every destructive target before yielding. A late operation may
  // finish for its initiating account, but must never touch the new account.
  const isCurrentRuntime = authService.captureRuntimeGuard();
  const cacheName = buildScopedCacheName(PODCAST_AUDIO_CACHE_BASE);
  const canonicalKey = getPodcastEpisodeOfflineKey(episodeId);
  const legacyAudioKey = audioUrl ? buildScopedCacheKey(audioUrl) : null;
  const legacyProxyKey = buildScopedCacheKey(
    `/api/podcast/episode/${episodeId}/download`,
  );
  const storageKey = getScopedOfflineEpisodesStorageKey();
  if (!canonicalKey) return false;
  try {
    const cache = await caches.open(cacheName);
    await cache.delete(canonicalKey);
    if (legacyAudioKey) await cache.delete(legacyAudioKey);
    await cache.delete(legacyProxyKey);
    const offlineEpisodes = JSON.parse(
      localStorage.getItem(storageKey) || "[]",
    ) as number[];
    const updated = offlineEpisodes.filter((id) => id !== episodeId);
    localStorage.setItem(storageKey, JSON.stringify(updated));

    return isCurrentRuntime();
  } catch (error) {
    reportWebActionFailure(error, {
      operation: "podcast.offline.remove",
    });
    return false;
  }
}

export function getOfflineEpisodeIds() {
  if (!authService.getSessionScope()) return [];
  try {
    const storageKey = getScopedOfflineEpisodesStorageKey();
    return JSON.parse(localStorage.getItem(storageKey) || "[]") as number[];
  } catch (error) {
    reportWebActionFailure(error, {
      operation: "podcast.offline.index_read",
      severity: "warning",
    });
    return [];
  }
}

export async function getStorageEstimate(): Promise<StorageEstimateResult> {
  if ("storage" in navigator && "estimate" in navigator.storage) {
    const estimate = await navigator.storage.estimate();
    return {
      used: estimate.usage || 0,
      quota: estimate.quota || 0,
      usedMB: ((estimate.usage || 0) / 1024 / 1024).toFixed(1),
      quotaMB: ((estimate.quota || 0) / 1024 / 1024).toFixed(0),
    };
  }
  return { used: 0, quota: 0, usedMB: "0", quotaMB: "Unknown" };
}

export async function clearPodcastCache() {
  if (!authService.getSessionScope()) return false;
  const isCurrentRuntime = authService.captureRuntimeGuard();
  const cacheName = buildScopedCacheName(PODCAST_AUDIO_CACHE_BASE);
  const storageKey = getScopedOfflineEpisodesStorageKey();
  try {
    await caches.delete(cacheName);
    localStorage.removeItem(storageKey);
    return isCurrentRuntime();
  } catch (error) {
    reportWebActionFailure(error, {
      operation: "podcast.offline.cache_clear",
    });
    return false;
  }
}
