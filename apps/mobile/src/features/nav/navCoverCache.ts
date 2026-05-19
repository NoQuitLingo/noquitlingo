import {
  cacheDirectory,
  createDownloadResumable,
  getInfoAsync,
  makeDirectoryAsync,
} from "expo-file-system/legacy";
import { authService } from "@lumoralingo/api";

const NAV_COVER_CACHE_DIR = cacheDirectory
  ? `${cacheDirectory}nav-covers/`
  : null;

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

export const cacheProtectedCover = async (
  url: string,
  token: string,
  cacheScopeKey: string,
) => {
  if (!NAV_COVER_CACHE_DIR) return null;

  const scopedCacheKey = `${cacheScopeKey}:${url}`;
  const existing = coverDownloadInflight.get(scopedCacheKey);
  if (existing) return existing;

  const task = (async () => {
    const downloadWithToken = async (accessToken: string) => {
      const filePath = `${NAV_COVER_CACHE_DIR}${hashCoverUrl(scopedCacheKey)}.img`;
      const cachedInfo = await getInfoAsync(filePath);
      if (cachedInfo.exists) {
        return cachedInfo.uri || filePath;
      }

      const resumable = createDownloadResumable(url, filePath, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
      const result = await resumable.downloadAsync();
      return result?.uri || filePath;
    };

    try {
      const ready = await ensureNavCoverCacheDir();
      if (!ready) return null;
      try {
        return await downloadWithToken(token);
      } catch {
        await authService.refreshAccessToken();
        const refreshedToken = await authService.getAccessToken();
        if (!refreshedToken) return null;
        return await downloadWithToken(refreshedToken);
      }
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
  token: string;
  cacheScopeKey: string;
  concurrency?: number;
  isCancelled?: () => boolean;
  cacheOne?: CacheProtectedCoverOne;
  onCompleted?: (url: string, localUri: string) => void;
  onFailed?: (url: string) => void;
};

export const cacheProtectedCovers = async ({
  urls,
  token,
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

      const localUri = await cacheOne(url, token, cacheScopeKey);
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
