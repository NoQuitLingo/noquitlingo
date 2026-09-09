import {
  authFetch,
  getAccessToken,
  isTokenExpired,
  refreshAccessToken,
} from "../api/auth";
import { authService, AuthRuntimeChangedError } from "@lumoralingo/api";
import { resolveApiUrl } from "./backendEndpoint";
import { reportWebActionFailure } from "./actionFailureReporting";
import {
  clearPodcastCache,
  downloadEpisodeForOffline,
  getOfflineEpisodeIds,
  removeOfflineEpisode,
} from "./offline";
import {
  deleteDesktopPath,
  downloadPodcastEpisodeToDesktopPath,
  statDesktopPath,
  type SaveFileToPathResult,
} from "./desktopBridge";
import {
  getDesktopAudioScopeDigest,
  getDesktopAudioPathsForRemoval,
  getDesktopExportedAudioRecordAsync,
  getValidatedDesktopExportedAudioPath,
  isDesktopPodcastFileNameCompatibleWithEpisodeTitle,
  listDesktopExportedAudioEpisodeIdsAsync,
  listDesktopExportedAudioRecordsAsync,
  pruneInvalidDesktopExportedAudioRecords,
  removeDesktopExportedAudioPath,
  restoreDesktopExportedAudioPathsFromSearchDirectories,
  setDesktopExportedAudioPath,
} from "./desktopAudioLibrary";

const DESKTOP_LOCAL_PROFILE_STORAGE_KEY =
  "lumoralingo:desktop-local-profile-id";
const LOCAL_PROFILE_ID_HEADER = "X-Lumora-Local-Profile-Id";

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

const episodeLocks = new Map<string, Promise<void>>();
export const DESKTOP_AUDIO_ASSOCIATED_EVENT = "lumora:desktop-audio-associated";

function captureOfflineRuntime() {
  const scope = authService.getSessionScope();
  const isCurrent = authService.captureRuntimeGuard();
  return () => {
    if (!scope || !isCurrent()) throw new AuthRuntimeChangedError();
  };
}

function createDesktopDownloadFailure(
  errorCode: SaveFileToPathResult["errorCode"],
): Error {
  if (errorCode === "cancelled") {
    return Object.assign(new Error("Download cancelled."), {
      code: "download_cancelled",
      name: "AbortError",
    });
  }
  if (errorCode === "invalid_request") {
    return Object.assign(
      new Error(
        "The download couldn't start. Refresh the podcast and try again.",
      ),
      { code: "invalid_download_request" },
    );
  }
  return Object.assign(
    new Error(
      "The episode couldn't be saved. Check folder access and available space, then try again.",
    ),
    { code: "desktop_download_failed" },
  );
}

function getFileNameFromPath(filePath: string): string {
  return filePath.trim().split(/[\\/]/).pop() || filePath.trim();
}

async function fetchCurrentBackendEpisodeTitleMap(
  episodeIds: number[],
): Promise<Map<number, string> | null> {
  const uniqueIds = Array.from(
    new Set(episodeIds.filter((id) => Number.isFinite(id) && id > 0)),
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
      EpisodeBatchResponseItem[] | null;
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
  const assertCurrent = captureOfflineRuntime();
  const records = await listDesktopExportedAudioRecordsAsync();
  assertCurrent();
  const unverifiedRecords = records.filter(({ record }) => !record.sourceTitle);
  if (unverifiedRecords.length === 0) {
    return false;
  }

  const titleByEpisodeId = await fetchCurrentBackendEpisodeTitleMap(
    unverifiedRecords.map(({ episodeId }) => episodeId),
  );
  assertCurrent();
  if (!titleByEpisodeId) {
    return false;
  }

  let removed = false;
  for (const { episodeId, record } of unverifiedRecords) {
    assertCurrent();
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
      assertCurrent();
      removed = true;
      continue;
    }

    await setDesktopExportedAudioPath(episodeId, record.path, {
      size: record.size,
      mtimeMs: record.mtimeMs,
      sourceTitle: title,
      ownsFile: record.ownsFile,
    });
    assertCurrent();
  }

  return removed;
}

function createDesktopDownloadTransferId(episodeId: number): string {
  const randomId =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `podcast-${episodeId}-${randomId}`.replace(/[^A-Za-z0-9_-]/g, "-");
}

function resolveDesktopDownloadUrl(path: string): string {
  return resolveApiUrl(path);
}

async function getDesktopDownloadHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  let token = await getAccessToken();
  if (token && (await isTokenExpired())) {
    try {
      await refreshAccessToken();
      token = await getAccessToken();
    } catch {
      token = null;
    }
  }

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const localProfileId = localStorage
      .getItem(DESKTOP_LOCAL_PROFILE_STORAGE_KEY)
      ?.trim();
    if (localProfileId) {
      headers[LOCAL_PROFILE_ID_HEADER] = localProfileId;
    }
  } catch {
    // Authorization remains sufficient for normal account-backed downloads.
  }

  return headers;
}

async function withEpisodeLock<T>(
  episodeId: number,
  fn: () => Promise<T>,
): Promise<T> {
  const assertCurrent = captureOfflineRuntime();
  assertCurrent();
  const key = `${authService.getSessionScope()}::${episodeId}`;
  const previous = episodeLocks.get(key) || Promise.resolve();
  let release: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  episodeLocks.set(key, tail);

  await previous;
  try {
    assertCurrent();
    return await fn();
  } finally {
    release();
    if (episodeLocks.get(key) === tail) {
      episodeLocks.delete(key);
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

async function resolveDesktopEpisodeFileName(
  episode: PodcastOfflineEpisodeInput,
): Promise<string> {
  const safeTitle = sanitizeFileName(episode.title) || "episode";
  const scopeDigest = await getDesktopAudioScopeDigest();
  return `${episode.id}_${safeTitle}.lumora-${scopeDigest}.${inferAudioExtension(episode.audio_url)}`;
}

function joinDesktopPath(basePath: string, fileName: string): string {
  const normalizedBase = basePath.trim().replace(/[\\/]+$/g, "");
  return `${normalizedBase}/${fileName}`;
}

export async function loadOfflineEpisodeIds(
  desktopRuntime: boolean,
  options: { allowBackendMetadataLookup?: boolean } = {},
): Promise<number[]> {
  const assertCurrent = captureOfflineRuntime();
  if (desktopRuntime) {
    await pruneInvalidDesktopExportedAudioRecords();
    assertCurrent();
    const allowBackendMetadataLookup =
      options.allowBackendMetadataLookup !== false;
    if (allowBackendMetadataLookup) {
      await removeDesktopRecordsMismatchingCurrentBackend();
      assertCurrent();
      await restoreDesktopExportedAudioPathsFromSearchDirectories({
        resolveExpectedTitles: async (episodeIds) =>
          (await fetchCurrentBackendEpisodeTitleMap(episodeIds)) || new Map(),
      });
      assertCurrent();
    }
    const ids = await listDesktopExportedAudioEpisodeIdsAsync();
    assertCurrent();
    return ids;
  }
  return getOfflineEpisodeIds();
}

/** Capture before showing confirmation; switching accounts retires this action. */
export function prepareLegacyDesktopAudioRecovery():
  (() => Promise<number[]>) | null {
  if (!authService.getSessionScope()) return null;
  const assertCurrent = captureOfflineRuntime();
  return async () => {
    assertCurrent();
    const ids = await restoreDesktopExportedAudioPathsFromSearchDirectories({
      allowLegacyRecovery: true,
      resolveExpectedTitles: async (episodeIds) => {
        const titles = await fetchCurrentBackendEpisodeTitleMap(episodeIds);
        assertCurrent();
        if (!titles)
          throw Object.assign(
            new Error("Audio association requires current metadata"),
            { code: "desktop_audio_recovery_unavailable" },
          );
        return titles;
      },
    });
    assertCurrent();
    if (ids.length && typeof window !== "undefined")
      window.dispatchEvent(new Event(DESKTOP_AUDIO_ASSOCIATED_EVENT));
    return ids;
  };
}

export async function downloadEpisodeForRuntime(
  desktopRuntime: boolean,
  episode: PodcastOfflineEpisodeInput,
  desktopDirectoryPath: string | null,
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
  useBackendAudioProxy = false,
): Promise<void> {
  const assertCurrent = captureOfflineRuntime();
  return withEpisodeLock(episode.id, async () => {
    if (!desktopRuntime) {
      await downloadEpisodeForOffline(
        episode.id,
        episode.audio_url,
        onProgress,
        signal || null,
        episode.file_size || null,
        useBackendAudioProxy,
      );
      return;
    }

    if (!desktopDirectoryPath) {
      throw new Error("Desktop download directory is not configured.");
    }

    const fileName = await resolveDesktopEpisodeFileName(episode);
    assertCurrent();

    const existingPath = await getValidatedDesktopExportedAudioPath(episode.id);
    assertCurrent();
    if (existingPath) {
      onProgress?.(100, 100);
      return;
    }

    const candidatePath = joinDesktopPath(desktopDirectoryPath, fileName);
    const candidateStat = await statDesktopPath(candidatePath);
    assertCurrent();
    if (
      candidateStat?.exists &&
      !candidateStat.isDirectory &&
      candidateStat.size > 0
    ) {
      await setDesktopExportedAudioPath(episode.id, candidatePath, {
        size: candidateStat.size,
        mtimeMs: candidateStat.mtimeMs,
        sourceTitle: episode.title,
      });
      assertCurrent();
      onProgress?.(100, 100);
      return;
    }

    const proxyDownloadPath = `/api/podcast/episode/${episode.id}/download`;
    const downloadUrl = useBackendAudioProxy
      ? resolveDesktopDownloadUrl(proxyDownloadPath)
      : episode.audio_url;
    if (!downloadUrl) {
      throw Object.assign(
        new Error("This episode doesn't have downloadable audio."),
        { code: "audio_source_missing" },
      );
    }
    const headers = useBackendAudioProxy
      ? await getDesktopDownloadHeaders()
      : undefined;
    assertCurrent();
    const result: SaveFileToPathResult =
      await downloadPodcastEpisodeToDesktopPath(
        {
          transferId: createDesktopDownloadTransferId(episode.id),
          url: downloadUrl,
          directoryPath: desktopDirectoryPath,
          fileName,
          headers,
        },
        onProgress,
        signal,
      );
    assertCurrent();

    if (!result.ok || !result.savedPath) {
      if (result.errorCode !== "cancelled") {
        reportWebActionFailure(
          { code: result.errorCode || "desktop_download_failed" },
          { operation: "podcast.download.desktop" },
        );
      }
      throw createDesktopDownloadFailure(result.errorCode);
    }

    const savedStat = await statDesktopPath(result.savedPath);
    assertCurrent();
    if (!savedStat?.exists || savedStat.isDirectory || savedStat.size <= 0)
      throw createDesktopDownloadFailure("write_failed");
    await setDesktopExportedAudioPath(episode.id, result.savedPath, {
      size: savedStat?.size,
      mtimeMs: savedStat?.mtimeMs,
      sourceTitle: episode.title,
    });
    assertCurrent();
    onProgress?.(100, 100);
  });
}

export async function removeOfflineEpisodeForRuntime(
  desktopRuntime: boolean,
  episodeId: number,
  audioUrl: string,
): Promise<boolean> {
  const assertCurrent = captureOfflineRuntime();
  if (!desktopRuntime) {
    return removeOfflineEpisode(episodeId, audioUrl);
  }

  return withEpisodeLock(episodeId, async () => {
    const record = await getDesktopExportedAudioRecordAsync(episodeId);
    assertCurrent();
    if (record) {
      for (const localPath of getDesktopAudioPathsForRemoval(record)) {
        assertCurrent();
        if (!(await deleteDesktopPath(localPath))) return false;
        assertCurrent();
      }
    }
    await removeDesktopExportedAudioPath(episodeId);
    assertCurrent();
    return true;
  });
}

export async function clearOfflineForRuntime(
  desktopRuntime: boolean,
): Promise<boolean> {
  const assertCurrent = captureOfflineRuntime();
  if (!desktopRuntime) {
    return clearPodcastCache();
  }

  const records = await listDesktopExportedAudioRecordsAsync();
  assertCurrent();
  const removed = await Promise.all(
    records.map((row) =>
      withEpisodeLock(row.episodeId, async () => {
        assertCurrent();
        const current = await getDesktopExportedAudioRecordAsync(row.episodeId);
        assertCurrent();
        if (
          !current ||
          current.path !== row.record.path ||
          current.updatedAt !== row.record.updatedAt
        )
          return false;
        for (const localPath of getDesktopAudioPathsForRemoval(row.record)) {
          assertCurrent();
          if (!(await deleteDesktopPath(localPath))) return false;
          assertCurrent();
        }
        await removeDesktopExportedAudioPath(row.episodeId);
        assertCurrent();
        return true;
      }),
    ),
  );

  assertCurrent();
  return removed.every(Boolean);
}
