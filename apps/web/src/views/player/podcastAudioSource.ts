import { getCachedAudioUrl } from "../../utils/offline";
import { authService, AuthRuntimeChangedError } from "@noquitlingo/api";
import {
  type PodcastPosition,
  requirePodcastPlaybackRelay,
  resolvePodcastReadEpisode,
} from "@noquitlingo/shared/local-data";
import { ensurePodcastAudioRelayAllowed } from "@noquitlingo/shared/client-policy";
import { getPodcastEpisodeOfflineKey } from "../../utils/podcastOfflineIdentity";
import {
  createDesktopLocalMediaUrl,
  createDesktopPodcastMediaUrl,
  releaseDesktopPodcastMediaUrl,
  isDesktopRuntime,
  readDesktopBinaryFile,
  statDesktopPath,
} from "../../utils/desktopBridge";
import {
  resolveDesktopExportedAudioForPlayback,
  type DesktopAudioRecord,
} from "../../utils/desktopAudioLibrary";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";
import { authFetch } from "../../api/auth";
import {
  assertSecurePodcastAudioUrl,
  InsecurePodcastAudioError,
  isInsecurePodcastAudioError,
} from "@noquitlingo/shared/podcast-media";

export type PodcastAudioUrlSource =
  "desktop-file" | "desktop-remote" | "cache" | "backend-proxy" | "remote";

export type ResolvedPodcastAudioSource = {
  audioUrl: string;
  source: PodcastAudioUrlSource;
  desktopDownload?: DesktopAudioRecord;
  ownedObjectUrl?: string;
  resume?: PodcastPosition;
  release?: () => void;
  reason?: string;
};

export type ResolvePodcastAudioSourceOptions = {
  proxyPlaybackEnabled?: boolean;
  localOnly?: boolean;
  savedProjection?: { isCurrent: () => boolean };
};

export function canUseRealtimeCaptionsForPodcastAudio(
  source: PodcastAudioUrlSource | null | undefined,
  audioUrl: string | null | undefined,
): boolean {
  const normalizedUrl = (audioUrl || "").trim().toLowerCase();
  if (normalizedUrl.startsWith("blob:")) {
    return true;
  }
  return source === "desktop-file" || source === "cache";
}

// Legacy base64 IPC remains useful for small files, but must stay bounded.
const MAX_DESKTOP_AUDIO_BLOB_FALLBACK_BYTES = 16 * 1024 * 1024;
const GENERIC_BINARY_MIME_TYPES = new Set([
  "application/octet-stream",
  "binary/octet-stream",
]);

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

async function getEpisodePlaybackMediaToken(
  episodeId: number,
): Promise<string | null> {
  try {
    const response = await authFetch(
      `/api/podcast/episode/${episodeId}/playback-token`,
    );
    if (!response.ok) {
      if (isInsecurePodcastAudioError(await response.json().catch(() => null)))
        throw new InsecurePodcastAudioError();
      return null;
    }
    const payload = (await response.json().catch(() => null)) as {
      media_token?: unknown;
    } | null;
    const mediaToken =
      typeof payload?.media_token === "string"
        ? payload.media_token.trim()
        : "";
    return mediaToken || null;
  } catch (error) {
    if (isInsecurePodcastAudioError(error)) throw error;
    return null;
  }
}

function appendMediaToken(url: string, mediaToken: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set("media_token", mediaToken);
    return parsed.toString();
  } catch {
    const separator = url.includes("?") ? "&" : "?";
    return `${url}${separator}media_token=${encodeURIComponent(mediaToken)}`;
  }
}

async function buildEpisodeProxyPlaybackUrl(
  episodeId: number,
): Promise<string | null> {
  const proxyPath = buildEpisodeProxyCacheKey(episodeId);
  if (!proxyPath) {
    return null;
  }

  const mediaToken = await getEpisodePlaybackMediaToken(episodeId);
  if (mediaToken) {
    return appendMediaToken(
      resolveBackendResourceUrl(proxyPath, {
        accessTokenFallback: "never",
      }),
      mediaToken,
    );
  }

  return resolveBackendResourceUrl(proxyPath, {
    accessTokenFallback: "always",
  });
}

function inferAudioMimeTypeFromPath(filePath: string): string | null {
  const match = filePath
    .trim()
    .toLowerCase()
    .match(/\.([a-z0-9]+)(?:\?|$)/);
  const ext = match?.[1];
  if (!ext) {
    return null;
  }

  switch (ext) {
    case "mp3":
    case "mpeg":
      return "audio/mpeg";
    case "m4a":
    case "mp4":
      return "audio/mp4";
    case "wav":
      return "audio/wav";
    case "ogg":
    case "oga":
    case "opus":
      return "audio/ogg";
    case "aac":
      return "audio/aac";
    case "flac":
      return "audio/flac";
    case "webm":
      return "audio/webm";
    default:
      return null;
  }
}

function resolveDesktopAudioMimeType(
  filePath: string,
  mimeType: string,
): string {
  const normalizedMimeType = mimeType.trim().toLowerCase();
  if (
    normalizedMimeType &&
    !GENERIC_BINARY_MIME_TYPES.has(normalizedMimeType)
  ) {
    return normalizedMimeType;
  }

  return inferAudioMimeTypeFromPath(filePath) || "audio/mpeg";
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
  options: ResolvePodcastAudioSourceOptions = {},
): Promise<ResolvedPodcastAudioSource> {
  const isCurrent = authService.captureRuntimeGuard();
  const resolved = await resolveAudioForRuntime(
    episodeId,
    remoteAudioUrl,
    options,
    isCurrent,
  );
  if (!isCurrent()) {
    if (resolved.ownedObjectUrl) URL.revokeObjectURL(resolved.ownedObjectUrl);
    resolved.release?.();
    throw new AuthRuntimeChangedError();
  }
  return resolved;
}

async function resolveAudioForRuntime(
  episodeId: number,
  remoteAudioUrl: string,
  options: ResolvePodcastAudioSourceOptions,
  isCurrent: () => boolean,
): Promise<ResolvedPodcastAudioSource> {
  if (isDesktopRuntime()) {
    try {
      const desktopDownload =
        await resolveDesktopExportedAudioForPlayback(episodeId);
      if (desktopDownload) {
        const localPath = desktopDownload.path;
        const streamUrl = await createDesktopLocalMediaUrl(localPath);
        if (streamUrl) {
          return {
            audioUrl: streamUrl,
            source: "desktop-file",
            desktopDownload,
            reason: "desktop-local-stream",
          };
        }

        const stat = await statDesktopPath(localPath);
        if (
          stat?.exists &&
          !stat.isDirectory &&
          stat.size > 0 &&
          stat.size <= MAX_DESKTOP_AUDIO_BLOB_FALLBACK_BYTES
        ) {
          const payload = await readDesktopBinaryFile(localPath);
          const mimeType = resolveDesktopAudioMimeType(
            payload?.fileName || localPath,
            payload?.mimeType || "",
          );
          const blob = payload?.dataBase64
            ? base64ToBlob(payload.dataBase64, mimeType)
            : null;
          if (blob && blob.size > 0) {
            const objectUrl = URL.createObjectURL(blob);
            return {
              audioUrl: objectUrl,
              source: "desktop-file",
              desktopDownload,
              ownedObjectUrl: objectUrl,
              reason: "desktop-local-file",
            };
          }
        }
      }
    } catch {
      // Fall through to cache/remote resolution when local streaming fails.
    }
  }

  const cacheKeys: string[] = [];
  if (!isCurrent()) throw new AuthRuntimeChangedError();
  const canonicalKey = getPodcastEpisodeOfflineKey(episodeId);
  if (canonicalKey) cacheKeys.push(canonicalKey);
  const proxyCacheKey = buildEpisodeProxyCacheKey(episodeId);
  if (proxyCacheKey) {
    cacheKeys.push(proxyCacheKey);
  }
  if (remoteAudioUrl) cacheKeys.push(remoteAudioUrl);

  for (const cacheKey of cacheKeys) {
    if (!isCurrent()) throw new AuthRuntimeChangedError();
    const cachedUrl = await getCachedAudioUrl(cacheKey);
    if (cachedUrl) {
      return {
        audioUrl: cachedUrl,
        source: "cache",
        ownedObjectUrl: cachedUrl,
        reason: `cache:${cacheKey}`,
      };
    }
  }

  // A saved row is a projection. Check file owners first, then use the
  // same metadata and cursor admission as the feed, even on auto-advance.
  let resume: PodcastPosition | undefined;
  if (options.savedProjection) {
    const { episode } = await resolvePodcastReadEpisode(episodeId, {
      intent: "play",
      scope: authService.getSessionScope() ?? "",
      proxyPlaybackEnabled: Boolean(options.proxyPlaybackEnabled),
      localOnly: options.localOnly,
      isCurrent: options.savedProjection.isCurrent,
    });
    resume = episode;
    remoteAudioUrl = episode.audio_url;
  }
  if (remoteAudioUrl) assertSecurePodcastAudioUrl(remoteAudioUrl);

  if (!isCurrent()) throw new AuthRuntimeChangedError();
  if (
    await requirePodcastPlaybackRelay(
      Boolean(options.proxyPlaybackEnabled),
      ensurePodcastAudioRelayAllowed,
      options.localOnly,
    )
  ) {
    if (!isCurrent()) throw new AuthRuntimeChangedError();
    const proxyPlaybackUrl = await buildEpisodeProxyPlaybackUrl(episodeId);
    if (proxyPlaybackUrl) {
      return {
        audioUrl: proxyPlaybackUrl,
        source: "backend-proxy",
        resume,
        reason: "proxy-playback-enabled",
      };
    }
    throw new Error("Podcast audio relay unavailable");
  }

  if (isDesktopRuntime() && remoteAudioUrl) {
    if (!isCurrent()) throw new AuthRuntimeChangedError();
    const mediaUrl = await createDesktopPodcastMediaUrl(remoteAudioUrl);
    if (mediaUrl)
      return {
        audioUrl: mediaUrl,
        source: "desktop-remote",
        resume,
        reason: "desktop-publisher-stream",
        release: () => {
          void releaseDesktopPodcastMediaUrl(mediaUrl).catch(() => undefined);
        },
      };
  }

  return {
    audioUrl: remoteAudioUrl
      ? buildEpisodePlaybackUrl(episodeId, remoteAudioUrl)
      : "",
    source: "remote",
    resume,
    reason: "desktop-miss-and-cache-miss",
  };
}
