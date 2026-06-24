/**
 * Offline utilities for podcast caching.
 * Uses Cache API for audio storage and IndexedDB for metadata.
 */

import {
  buildScopedCacheKey,
  buildScopedCacheName,
  buildScopedStorageKey,
} from "./podcastOfflineScope";
import { authFetch } from "../api/auth";
import { resolveApiUrl } from "./backendEndpoint";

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
type DownloadFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

interface StorageEstimateResult {
  used: number;
  quota: number;
  usedMB: string;
  quotaMB: string;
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
    console.error("[Offline] Failed to check cache:", error);
    return false;
  }
}

export async function getCachedAudioUrl(url: string) {
  try {
    const scopedKey = buildScopedCacheKey(url);
    if (!scopedKey) {
      return null;
    }

    const cache = await openScopedPodcastCache();
    const response = await cache.match(scopedKey);
    if (!response) return null;

    if (response.type === "opaque") {
      // Opaque responses cannot be read as Blob by JS, and serving them via
      // Service Worker to <audio> elements is unreliable (missing Content-Type,
      // Range request failures). Treat as cache miss so caller falls back to
      // normal network playback which works fine.
      console.warn(
        "[Offline] Opaque response found in cache — treating as cache miss (unplayable)",
      );
      // Clean up the unusable opaque entry
      await cache.delete(scopedKey);
      return null;
    }

    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    console.log("[Offline] Created Object URL from cache:", url);
    return objectUrl;
  } catch (error) {
    console.error("[Offline] Failed to get cached audio:", error);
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
    console.error("[Offline] Failed to cache provided audio blob:", error);
    return false;
  }
}

export async function downloadEpisodeForOffline(
  episodeId: number,
  audioUrl: string,
  onProgress?: ProgressCallback,
  signal: AbortSignal | null = null,
  knownFileSize: number | null = null,
  useBackendAudioProxy = false,
) {
  if (!audioUrl) {
    throw new Error("Audio URL is required for direct download");
  }

  if (!useBackendAudioProxy) {
    // Direct mode avoids backend bandwidth. If the CDN cannot be downloaded
    // directly, the user can enable Podcast Audio Proxy and retry.
    let corsSucceeded = false;
    let corsVerified = false;
    let directDownloadError: unknown = null;

    try {
      console.log(`[Offline] Attempting direct CORS download from: ${audioUrl}`);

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
        console.warn("[Offline] CORS HEAD failed, will try CORS GET probe");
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
          console.warn("[Offline] CORS GET probe also failed - CDN has no CORS");
        }
      }

      // 1c: CORS verified and we have a size -> chunked download from CDN
      if (corsVerified && totalSize > 0) {
        await performChunkedDownload(
          audioUrl,
          audioUrl,
          totalSize,
          contentType,
          onProgress,
          signal,
        );
        updateOfflineIndex(episodeId);
        console.log(`[Offline] Direct CORS download successful for ${episodeId}`);
        corsSucceeded = true;
      } else if (corsVerified) {
        await performStreamDownload(
          audioUrl,
          audioUrl,
          contentType,
          onProgress,
          signal,
        );
        updateOfflineIndex(episodeId);
        console.log(
          `[Offline] Direct CORS stream download successful for ${episodeId}`,
        );
        corsSucceeded = true;
      }
    } catch (corsError) {
      if (signal?.aborted) {
        console.log("[Offline] Download cancelled by user");
        throw corsError;
      }
      directDownloadError = corsError;
      console.warn(
        `[Offline] Direct CDN download failed for ${episodeId}`,
        corsError,
      );
    }

    if (corsSucceeded) return true;

    throw directDownloadError instanceof Error
      ? directDownloadError
      : new Error(
          "Direct podcast download failed. Enable Podcast Audio Proxy to route downloads through the backend.",
        );
  }

  // Backend audio proxy: used only when Podcast Audio Proxy is enabled.
  const proxyPath = `/api/podcast/episode/${episodeId}/download`;
  const proxyUrl = resolveApiUrl(proxyPath);
  console.warn(
    `[Offline] Podcast Audio Proxy enabled, using backend proxy: ${proxyUrl}`,
  );

  try {
    const headResponse = await authFetch(proxyUrl, {
      method: "HEAD",
      signal: signal || undefined,
    });

    const cl = headResponse.headers.get("content-length");
    const proxySize = cl ? Number.parseInt(cl, 10) : 0;
    const proxyContentType =
      headResponse.headers.get("content-type") || "audio/mpeg";

    if (proxySize > 0) {
      await performChunkedDownload(
        proxyUrl,
        audioUrl,
        proxySize,
        proxyContentType,
        onProgress,
        signal,
        authFetch,
      );
    } else {
      await performStreamDownload(
        proxyUrl,
        audioUrl,
        proxyContentType,
        onProgress,
        signal,
        authFetch,
      );
    }

    updateOfflineIndex(episodeId);
    console.log(`[Offline] Backend proxy download successful for ${episodeId}`);
    return true;
  } catch (proxyError) {
    if (signal?.aborted) {
      console.log("[Offline] Download cancelled by user");
    } else {
      console.error("[Offline] Backend proxy download failed:", proxyError);
    }
    throw proxyError;
  }
}

/**
 * Stream download without known content-length.
 * Reads the full response body as a blob and caches under `cacheKey`.
 */
async function performStreamDownload(
  sourceUrl: string,
  cacheKey: string,
  contentType: string,
  onProgress?: ProgressCallback,
  signal?: AbortSignal | null,
  fetcher: DownloadFetch = fetch,
) {
  const scopedKey = buildScopedCacheKey(cacheKey);
  if (!scopedKey) {
    throw new Error("Invalid cache key");
  }

  const response = await fetcher(sourceUrl, {
    signal: signal || undefined,
  });

  if (!response.ok) {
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

  const cache = await openScopedPodcastCache();
  await cache.put(scopedKey, cacheResponse);
  if (onProgress) onProgress(100, 100);
}

async function performChunkedDownload(
  sourceUrl: string,
  cacheKey: string,
  totalSize: number,
  contentType: string,
  onProgress?: ProgressCallback,
  signal?: AbortSignal | null,
  fetcher: DownloadFetch = fetch,
) {
  const scopedKey = buildScopedCacheKey(cacheKey);
  if (!scopedKey) {
    throw new Error("Invalid cache key");
  }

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
          throw new Error(`Chunk failed: ${response.status}`);
        }

        chunkData = await response.blob();
        break;
      } catch (error) {
        if (signal?.aborted) throw error;
        console.warn(
          `[Offline] Chunk retry ${4 - retries} for ${range}`,
          error,
        );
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

  const cache = await openScopedPodcastCache();
  await cache.put(scopedKey, cacheResponse);
}

function updateOfflineIndex(episodeId: number) {
  const storageKey = getScopedOfflineEpisodesStorageKey();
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
  try {
    const cache = await openScopedPodcastCache();
    await cache.delete(buildScopedCacheKey(audioUrl));
    await cache.delete(
      buildScopedCacheKey(`/api/podcast/episode/${episodeId}/download`),
    );

    const storageKey = getScopedOfflineEpisodesStorageKey();
    const offlineEpisodes = JSON.parse(
      localStorage.getItem(storageKey) || "[]",
    ) as number[];
    const updated = offlineEpisodes.filter((id) => id !== episodeId);
    localStorage.setItem(storageKey, JSON.stringify(updated));

    console.log(`[Offline] Episode ${episodeId} removed from cache`);
    return true;
  } catch (error) {
    console.error("[Offline] Remove failed:", error);
    return false;
  }
}

export function getOfflineEpisodeIds() {
  try {
    const storageKey = getScopedOfflineEpisodesStorageKey();
    return JSON.parse(localStorage.getItem(storageKey) || "[]") as number[];
  } catch {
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
  try {
    await caches.delete(buildScopedCacheName(PODCAST_AUDIO_CACHE_BASE));
    localStorage.removeItem(getScopedOfflineEpisodesStorageKey());
    console.log("[Offline] Podcast cache cleared");
    return true;
  } catch (error) {
    console.error("[Offline] Failed to clear cache:", error);
    return false;
  }
}
