import { authFetch } from "../api/auth";
import {
  cacheAudioBlob,
  clearPodcastCache,
  downloadEpisodeForOffline,
  getOfflineEpisodeIds,
  removeOfflineEpisode,
} from "./offline";
import {
  deleteDesktopPath,
  saveBlobToDesktopPath,
  statDesktopPath,
  type SaveFileToPathResult,
} from "./desktopBridge";
import {
  clearDesktopExportedAudioPaths,
  getDesktopExportedAudioPathAsync,
  getValidatedDesktopExportedAudioPath,
  isDesktopPodcastFileNameCompatibleWithEpisodeTitle,
  listDesktopExportedAudioEpisodeIdsAsync,
  listDesktopExportedAudioRecordsAsync,
  pruneInvalidDesktopExportedAudioRecords,
  removeDesktopExportedAudioPath,
  restoreDesktopExportedAudioPathsFromSearchDirectories,
  setDesktopExportedAudioPath,
} from "./desktopAudioLibrary";

type ProgressCallback = (received: number, total: number) => void;

type EpisodeBatchResponseItem = {
  episode?: {
    id?: unknown;
    title?: unknown;
  };
};

export type PodcastOfflineEpisodeInput = {
  id: number;
  title: string;
  audio_url: string;
  file_size?: number;
};

const episodeLocks = new Map<number, Promise<void>>();

function getFileNameFromPath(filePath: string): string {
  return filePath.trim().split(/[\\/]/).pop() || filePath.trim();
}

async function fetchCurrentBackendEpisodeTitleMap(
  episodeIds: number[],
): Promise<Map<number, string> | null> {
  const uniqueIds = Array.from(
    new Set(
      episodeIds.filter((id) => Number.isFinite(id) && id > 0),
    ),
  );
  if (uniqueIds.length === 0) {
    return new Map();
  }

  try {
    const response = await authFetch("/api/podcast/episodes/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ episode_ids: uniqueIds }),
    });
    if (!response.ok) {
      return null;
    }

    const payload = (await response.json().catch(() => null)) as
      | EpisodeBatchResponseItem[]
      | null;
    if (!Array.isArray(payload)) {
      return null;
    }

    const titleByEpisodeId = new Map<number, string>();
    for (const item of payload) {
      const rawId = item?.episode?.id;
      const rawTitle = item?.episode?.title;
      const episodeId = typeof rawId === "number" ? rawId : Number(rawId);
      const title = typeof rawTitle === "string" ? rawTitle.trim() : "";
      if (Number.isFinite(episodeId) && episodeId > 0 && title) {
        titleByEpisodeId.set(episodeId, title);
      }
    }
    return titleByEpisodeId;
  } catch {
    return null;
  }
}

async function removeDesktopRecordsMismatchingCurrentBackend(): Promise<boolean> {
  const records = await listDesktopExportedAudioRecordsAsync();
  const unverifiedRecords = records.filter(({ record }) => !record.sourceTitle);
  if (unverifiedRecords.length === 0) {
    return false;
  }

  const titleByEpisodeId = await fetchCurrentBackendEpisodeTitleMap(
    unverifiedRecords.map(({ episodeId }) => episodeId),
  );
  if (!titleByEpisodeId) {
    return false;
  }

  let removed = false;
  for (const { episodeId, record } of unverifiedRecords) {
    const title = titleByEpisodeId.get(episodeId);
    const fileName = getFileNameFromPath(record.path);
    if (
      !title ||
      !isDesktopPodcastFileNameCompatibleWithEpisodeTitle(
        fileName,
        episodeId,
        title,
      )
    ) {
      await removeDesktopExportedAudioPath(episodeId);
      removed = true;
      continue;
    }

    await setDesktopExportedAudioPath(episodeId, record.path, {
      size: record.size,
      mtimeMs: record.mtimeMs,
      sourceTitle: title,
    });
  }

  return removed;
}

async function downloadDesktopEpisodeBlob(
  episodeId: number,
  signal?: AbortSignal,
  onProgress?: ProgressCallback,
): Promise<Blob> {
  const response = await authFetch(
    `/api/podcast/episode/${episodeId}/download`,
    {
      signal: signal || undefined,
    },
  );
  if (!response.ok) {
    throw new Error(`Download failed (${response.status})`);
  }

  const contentType = response.headers.get("content-type") || "audio/mpeg";
  const contentLengthHeader = response.headers.get("content-length");
  const totalSize = contentLengthHeader
    ? Number.parseInt(contentLengthHeader, 10)
    : 0;

  if (!response.body) {
    if (onProgress) onProgress(1, 100);
    const blob = await response.blob();
    if (onProgress) onProgress(100, 100);
    return blob;
  }

  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }

    chunks.push(value.slice());
    received += value.byteLength;
    if (totalSize > 0) {
      onProgress?.(received, totalSize);
    }
  }

  if (totalSize <= 0) {
    onProgress?.(100, 100);
  }

  return new Blob(chunks, { type: contentType });
}

async function withEpisodeLock<T>(
  episodeId: number,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = episodeLocks.get(episodeId) || Promise.resolve();
  let release: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  episodeLocks.set(
    episodeId,
    previous.then(() => current),
  );

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (episodeLocks.get(episodeId) === current) {
      episodeLocks.delete(episodeId);
    }
  }
}

function sanitizeFileName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function inferAudioExtension(url: string): string {
  const match = url.match(/\.([a-zA-Z0-9]+)(?:\?|$)/);
  const ext = match?.[1]?.toLowerCase();
  if (!ext) return "mp3";
  return ext.slice(0, 8);
}

function resolveDesktopEpisodeFileName(
  episode: PodcastOfflineEpisodeInput,
): string {
  const safeTitle = sanitizeFileName(episode.title) || "episode";
  return `${episode.id}_${safeTitle}.${inferAudioExtension(episode.audio_url)}`;
}

function joinDesktopPath(basePath: string, fileName: string): string {
  const normalizedBase = basePath.trim().replace(/[\\/]+$/g, "");
  return `${normalizedBase}/${fileName}`;
}

export async function loadOfflineEpisodeIds(
  desktopRuntime: boolean,
): Promise<number[]> {
  if (desktopRuntime) {
    await pruneInvalidDesktopExportedAudioRecords();
    await removeDesktopRecordsMismatchingCurrentBackend();
    const indexedIds = await listDesktopExportedAudioEpisodeIdsAsync();
    if (indexedIds.length > 0) {
      return indexedIds;
    }

    await restoreDesktopExportedAudioPathsFromSearchDirectories({
      resolveExpectedTitles: async (episodeIds) =>
        (await fetchCurrentBackendEpisodeTitleMap(episodeIds)) || new Map(),
    });
    return listDesktopExportedAudioEpisodeIdsAsync();
  }
  return getOfflineEpisodeIds();
}

export async function downloadEpisodeForRuntime(
  desktopRuntime: boolean,
  episode: PodcastOfflineEpisodeInput,
  desktopDirectoryPath: string | null,
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
): Promise<void> {
  return withEpisodeLock(episode.id, async () => {
    if (!desktopRuntime) {
      await downloadEpisodeForOffline(
        episode.id,
        episode.audio_url,
        onProgress,
        signal || null,
        episode.file_size || null,
      );
      console.info(`[Offline] Cached web episode ${episode.id}`);
      return;
    }

    if (!desktopDirectoryPath) {
      throw new Error("Desktop download directory is not configured.");
    }

    const fileName = resolveDesktopEpisodeFileName(episode);

    const existingPath = await getValidatedDesktopExportedAudioPath(episode.id);
    if (existingPath) {
      console.info(
        `[Offline] Desktop episode ${episode.id} already exists at ${existingPath}`,
      );
      onProgress?.(100, 100);
      return;
    }

    const candidatePath = joinDesktopPath(desktopDirectoryPath, fileName);
    const candidateStat = await statDesktopPath(candidatePath);
    if (candidateStat?.exists && !candidateStat.isDirectory) {
      await setDesktopExportedAudioPath(episode.id, candidatePath, {
        size: candidateStat.size,
        mtimeMs: candidateStat.mtimeMs,
        sourceTitle: episode.title,
      });
      console.info(
        `[Offline] Re-indexed existing desktop episode ${episode.id} from ${candidatePath}`,
      );
      onProgress?.(100, 100);
      return;
    }

    const blob = await downloadDesktopEpisodeBlob(
      episode.id,
      signal,
      onProgress,
    );

    const cacheKeys = [
      episode.audio_url,
      `/api/podcast/episode/${episode.id}/download`,
    ];
    for (const key of cacheKeys) {
      await cacheAudioBlob(key, blob, blob.type || "audio/mpeg");
    }

    const result: SaveFileToPathResult = await saveBlobToDesktopPath(
      desktopDirectoryPath,
      fileName,
      blob,
    );

    if (!result.ok || !result.savedPath) {
      throw new Error(
        result.errorMessage || "Unable to save desktop audio file.",
      );
    }

    const savedStat = await statDesktopPath(result.savedPath);
    await setDesktopExportedAudioPath(episode.id, result.savedPath, {
      size: savedStat?.size,
      mtimeMs: savedStat?.mtimeMs,
      sourceTitle: episode.title,
    });
    console.info(
      `[Offline] Saved desktop episode ${episode.id} to ${result.savedPath}`,
    );
    onProgress?.(100, 100);
  });
}

export async function removeOfflineEpisodeForRuntime(
  desktopRuntime: boolean,
  episodeId: number,
  audioUrl: string,
): Promise<boolean> {
  if (!desktopRuntime) {
    const removed = await removeOfflineEpisode(episodeId, audioUrl);
    if (removed) {
      console.info(`[Offline] Removed cached web episode ${episodeId}`);
    }
    return removed;
  }

  return withEpisodeLock(episodeId, async () => {
    const localPath = await getDesktopExportedAudioPathAsync(episodeId);
    if (localPath) {
      await deleteDesktopPath(localPath);
    }
    await removeDesktopExportedAudioPath(episodeId);
    console.info(`[Offline] Removed desktop episode ${episodeId}`);
    return true;
  });
}

export async function clearOfflineForRuntime(
  desktopRuntime: boolean,
): Promise<boolean> {
  if (!desktopRuntime) {
    const cleared = await clearPodcastCache();
    if (cleared) {
      console.info("[Offline] Cleared web podcast cache");
    }
    return cleared;
  }

  const records = await listDesktopExportedAudioRecordsAsync();
  await Promise.all(
    records.map((row) =>
      withEpisodeLock(row.episodeId, async () => {
        await deleteDesktopPath(row.record.path);
      }),
    ),
  );

  await clearDesktopExportedAudioPaths();
  console.info("[Offline] Cleared desktop podcast files index");
  return true;
}
