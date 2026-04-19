import { getCachedAudioUrl } from "../../utils/offline";
import {
  isDesktopRuntime,
  readDesktopBinaryFile,
} from "../../utils/desktopBridge";
import { resolveDesktopExportedAudioPathForPlayback } from "../../utils/desktopAudioLibrary";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";

export type PodcastAudioUrlSource = "desktop-file" | "cache" | "remote";

export type ResolvedPodcastAudioSource = {
  audioUrl: string;
  source: PodcastAudioUrlSource;
  reason?: string;
};

function buildEpisodeProxyCacheKey(episodeId: number): string | null {
  if (!Number.isFinite(episodeId) || episodeId <= 0) {
    return null;
  }
  return `/api/podcast/episode/${episodeId}/download`;
}

function buildEpisodePlaybackUrl(
  episodeId: number,
  remoteAudioUrl: string,
): string {
  const _ = episodeId;
  return resolveBackendResourceUrl(remoteAudioUrl, {
    accessTokenFallback: "never",
  });
}

function base64ToBlob(dataBase64: string, mimeType: string): Blob | null {
  const normalized = dataBase64.trim();
  if (!normalized) {
    return null;
  }

  const decodedChunks: BlobPart[] = [];
  const chunkSize = 32_768;

  try {
    for (let offset = 0; offset < normalized.length; offset += chunkSize) {
      const encodedChunk = normalized.slice(offset, offset + chunkSize);
      const raw = atob(encodedChunk);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) {
        bytes[i] = raw.charCodeAt(i);
      }
      decodedChunks.push(bytes.buffer as ArrayBuffer);
    }

    return new Blob(decodedChunks, {
      type: mimeType || "audio/mpeg",
    });
  } catch {
    return null;
  }
}

export async function resolvePodcastAudioSource(
  episodeId: number,
  remoteAudioUrl: string,
): Promise<ResolvedPodcastAudioSource> {
  if (!remoteAudioUrl) {
    return { audioUrl: "", source: "remote", reason: "empty-remote-url" };
  }

  if (isDesktopRuntime()) {
    try {
      const localPath =
        await resolveDesktopExportedAudioPathForPlayback(episodeId);
      if (localPath) {
        const payload = await readDesktopBinaryFile(localPath);
        const blob = payload?.dataBase64
          ? base64ToBlob(payload.dataBase64, payload?.mimeType || "audio/mpeg")
          : null;
        if (blob && blob.size > 0) {
          return {
            audioUrl: URL.createObjectURL(blob),
            source: "desktop-file",
            reason: "desktop-local-file",
          };
        }
      }
    } catch {
      // Fall through to cache/remote resolution when the local desktop file
      // index is stale or IPC file access fails.
    }
  }

  const cacheKeys: string[] = [];
  const proxyCacheKey = buildEpisodeProxyCacheKey(episodeId);
  if (proxyCacheKey) {
    cacheKeys.push(proxyCacheKey);
  }
  cacheKeys.push(remoteAudioUrl);

  for (const cacheKey of cacheKeys) {
    const cachedUrl = await getCachedAudioUrl(cacheKey);
    if (cachedUrl) {
      return {
        audioUrl: cachedUrl,
        source: "cache",
        reason: `cache:${cacheKey}`,
      };
    }
  }

  return {
    audioUrl: buildEpisodePlaybackUrl(episodeId, remoteAudioUrl),
    source: "remote",
    reason: "desktop-miss-and-cache-miss",
  };
}
