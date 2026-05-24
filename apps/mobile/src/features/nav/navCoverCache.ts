import {
  cacheDirectory,
  createDownloadResumable,
  deleteAsync,
  getInfoAsync,
  makeDirectoryAsync,
  moveAsync,
} from "expo-file-system/legacy";
import { authService } from "@lumoralingo/api";

const NAV_COVER_CACHE_DIR = cacheDirectory
  ? `${cacheDirectory}nav-covers/`
  : null;

// Anything shorter than this is treated as a non-image (e.g. the 144-byte JSON
// body of a 401 "Not authenticated" response). The smallest reasonable cover
// thumbnail we render is several KB, so 1024 is a very conservative floor.
const MIN_VALID_COVER_BYTES = 1024;

const coverDownloadInflight = new Map<string, Promise<string | null>>();
const DEFAULT_PROTECTED_COVER_PREFETCH_CONCURRENCY = 4;

const hashCoverUrl = (value: string) => {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash << 5) - hash + value.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
};

const ensureNavCoverCacheDir = async () => {
  if (!NAV_COVER_CACHE_DIR) return false;
  const info = await getInfoAsync(NAV_COVER_CACHE_DIR);
  if (!info.exists) {
    await makeDirectoryAsync(NAV_COVER_CACHE_DIR, { intermediates: true });
  }
  return true;
};

const fileSize = async (uri: string): Promise<number | null> => {
  try {
    const info = await getInfoAsync(uri);
    if (!info.exists) return null;
    if ("size" in info && typeof info.size === "number") return info.size;
    return null;
  } catch {
    return null;
  }
};

const isValidCoverFile = async (uri: string): Promise<boolean> => {
  const size = await fileSize(uri);
  return size !== null && size >= MIN_VALID_COVER_BYTES;
};

const safeDelete = async (uri: string) => {
  try {
    await deleteAsync(uri, { idempotent: true });
  } catch {
    // ignore — best effort
  }
};

// Resolve a non-expired access token. Refreshes via authService when the cached
// expiry is past (or within the auth-service buffer). Returns null only when no
// refresh path is available — callers should treat that as "give up for now".
const ensureFreshAccessToken = async (): Promise<string | null> => {
  let expired = true;
  try {
    expired = await authService.isTokenExpired();
  } catch {
    expired = true;
  }
  if (expired) {
    try {
      await authService.refreshAccessToken();
    } catch {
      // refresh failed; fall through and try whatever (possibly null) token
    }
  }
  try {
    return await authService.getAccessToken();
  } catch {
    return null;
  }
};

export const cacheProtectedCover = async (
  url: string,
  cacheScopeKey: string,
): Promise<string | null> => {
  if (!NAV_COVER_CACHE_DIR) return null;

  const scopedCacheKey = `${cacheScopeKey}:${url}`;
  const existing = coverDownloadInflight.get(scopedCacheKey);
  if (existing) return existing;

  const task = (async (): Promise<string | null> => {
    try {
      const ready = await ensureNavCoverCacheDir();
      if (!ready) return null;

      const filePath = `${NAV_COVER_CACHE_DIR}${hashCoverUrl(scopedCacheKey)}.img`;
      const tempPath = `${filePath}.tmp`;

      // Validate any pre-existing cached file. Legacy versions of this module
      // wrote 401 error bodies (~144 bytes) here without checking HTTP status,
      // so we cannot trust mere existence — we must size-check before reuse.
      if (await isValidCoverFile(filePath)) {
        return filePath;
      }
      // Either missing or poisoned. Clear both slots before redownloading so a
      // partially-finished previous attempt cannot leak into this one.
      await safeDelete(filePath);
      await safeDelete(tempPath);

      const downloadOnce = async (accessToken: string) => {
        await safeDelete(tempPath);
        const resumable = createDownloadResumable(url, tempPath, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        return await resumable.downloadAsync();
      };

      let token = await ensureFreshAccessToken();
      if (!token) return null;

      let result = await downloadOnce(token);

      // Refresh-and-retry exactly once on 401, in case ensureFreshAccessToken
      // returned a token that the server still rejects (clock skew, just-rotated
      // signing key, multi-account race, etc.).
      if (result && result.status === 401) {
        try {
          await authService.refreshAccessToken();
        } catch {
          // ignore — handled by the null check below
        }
        const refreshed = await authService.getAccessToken();
        if (!refreshed || refreshed === token) {
          await safeDelete(tempPath);
          return null;
        }
        result = await downloadOnce(refreshed);
      }

      if (!result || result.status !== 200) {
        await safeDelete(tempPath);
        return null;
      }
      if (!(await isValidCoverFile(tempPath))) {
        await safeDelete(tempPath);
        return null;
      }

      try {
        await moveAsync({ from: tempPath, to: filePath });
      } catch {
        await safeDelete(tempPath);
        return null;
      }
      return filePath;
    } catch {
      return null;
    } finally {
      coverDownloadInflight.delete(scopedCacheKey);
    }
  })();

  coverDownloadInflight.set(scopedCacheKey, task);
  return task;
};

type CacheProtectedCoverOne = typeof cacheProtectedCover;

type CacheProtectedCoversOptions = {
  urls: string[];
  cacheScopeKey: string;
  concurrency?: number;
  isCancelled?: () => boolean;
  cacheOne?: CacheProtectedCoverOne;
  onCompleted?: (url: string, localUri: string) => void;
  onFailed?: (url: string) => void;
};

export const cacheProtectedCovers = async ({
  urls,
  cacheScopeKey,
  concurrency = DEFAULT_PROTECTED_COVER_PREFETCH_CONCURRENCY,
  isCancelled = () => false,
  cacheOne = cacheProtectedCover,
  onCompleted,
  onFailed,
}: CacheProtectedCoversOptions) => {
  const localUris: Record<string, string> = {};
  const completed = new Set<string>();
  const failed = new Set<string>();
  const normalizedConcurrency = Number.isFinite(concurrency)
    ? Math.max(1, Math.floor(concurrency))
    : DEFAULT_PROTECTED_COVER_PREFETCH_CONCURRENCY;
  const workerCount = Math.min(urls.length, normalizedConcurrency);
  let nextIndex = 0;

  const runWorker = async () => {
    while (!isCancelled()) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= urls.length) {
        return;
      }

      const url = urls[index];
      if (!url) {
        continue;
      }

      const localUri = await cacheOne(url, cacheScopeKey);
      if (isCancelled()) {
        return;
      }
      if (!localUri) {
        failed.add(url);
        onFailed?.(url);
        continue;
      }

      completed.add(url);
      localUris[url] = localUri;
      onCompleted?.(url, localUri);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, runWorker));

  return { localUris, completed, failed };
};
