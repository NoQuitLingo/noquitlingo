import { useCallback, useEffect, useRef, useState } from "react";
import { getStorageEstimate } from "../../utils/offline";
import {
  getDesktopSystemPath,
  listDesktopTasks,
  removeDesktopTask,
  upsertDesktopTask,
} from "../../utils/desktopBridge";
import {
  clearOfflineForRuntime,
  downloadEpisodeForRuntime,
  loadOfflineEpisodeIds,
  removeOfflineEpisodeForRuntime,
} from "../../utils/podcastOfflineStorage";
import { getPodcastOfflineScope } from "../../utils/podcastOfflineScope";
import { cacheDesktopLocalPodcastEpisode } from "../../utils/podcastLocalAdapter";

export interface PodcastDownloadEpisode {
  id: number;
  title: string;
  audio_url: string;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
  } | null;
  published_at?: string | null;
  duration_seconds?: number;
  file_size?: number;
  transcript_status?: string | null;
  position_seconds?: number | null;
  is_finished?: boolean | null;
}

export interface DownloadItemState {
  status: "idle" | "downloading" | "done" | "error";
  progress: number;
  error?: string;
}

export interface StorageInfo {
  used: number;
  quota: number;
  usedMB: string;
  quotaMB: string;
}

const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  return "Unknown error";
};

const PENDING_DESKTOP_DOWNLOADS_KEY =
  "lumoralingo.podcast.pendingDesktopDownloads.v1";

type PendingDesktopDownloadRecord = {
  episodeId: number;
  title: string;
  updatedAt: string;
};

function readPendingDesktopDownloads(): Record<string, PendingDesktopDownloadRecord> {
  try {
    const raw = localStorage.getItem(PENDING_DESKTOP_DOWNLOADS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") {
      return {};
    }

    const records: Record<string, PendingDesktopDownloadRecord> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") {
        continue;
      }
      const rawRecord = value as Record<string, unknown>;
      const episodeId =
        typeof rawRecord.episodeId === "number"
          ? rawRecord.episodeId
          : Number(key);
      if (!Number.isFinite(episodeId) || episodeId <= 0) {
        continue;
      }
      records[String(episodeId)] = {
        episodeId,
        title:
          typeof rawRecord.title === "string" && rawRecord.title.trim()
            ? rawRecord.title.trim()
            : `Episode ${episodeId}`,
        updatedAt:
          typeof rawRecord.updatedAt === "string" && rawRecord.updatedAt.trim()
            ? rawRecord.updatedAt.trim()
            : new Date().toISOString(),
      };
    }
    return records;
  } catch {
    return {};
  }
}

function writePendingDesktopDownloads(
  records: Record<string, PendingDesktopDownloadRecord>,
): void {
  try {
    localStorage.setItem(PENDING_DESKTOP_DOWNLOADS_KEY, JSON.stringify(records));
  } catch {
    // Pending download recovery is best-effort.
  }
}

function rememberPendingDesktopDownload(episode: PodcastDownloadEpisode): void {
  const records = readPendingDesktopDownloads();
  records[String(episode.id)] = {
    episodeId: episode.id,
    title: episode.title || `Episode ${episode.id}`,
    updatedAt: new Date().toISOString(),
  };
  writePendingDesktopDownloads(records);
}

function forgetPendingDesktopDownload(episodeId: number): void {
  const records = readPendingDesktopDownloads();
  if (!records[String(episodeId)]) {
    return;
  }
  delete records[String(episodeId)];
  writePendingDesktopDownloads(records);
}

function clearCompletedPendingDesktopDownloads(offlineIds: number[]): void {
  const records = readPendingDesktopDownloads();
  let changed = false;
  for (const episodeId of offlineIds) {
    if (records[String(episodeId)]) {
      delete records[String(episodeId)];
      changed = true;
    }
  }
  if (changed) {
    writePendingDesktopDownloads(records);
  }
}

interface UsePodcastDownloadManagerParams {
  desktopRuntime: boolean;
  authReady: boolean;
  scopeRefreshKey: string;
  desktopContentDownloadDir?: string;
  useBackendAudioProxy?: boolean;
  allowBackendMetadataLookup?: boolean;
  updateDesktopContentDownloadDir: (path: string) => void;
  addToast: (
    message: string,
    type?: "success" | "error" | "warning" | "info",
  ) => void;
}

export const usePodcastDownloadManager = ({
  desktopRuntime,
  authReady,
  scopeRefreshKey,
  desktopContentDownloadDir,
  useBackendAudioProxy = false,
  allowBackendMetadataLookup = true,
  updateDesktopContentDownloadDir,
  addToast,
}: UsePodcastDownloadManagerParams) => {
  const [downloadState, setDownloadState] = useState<
    Record<number, DownloadItemState>
  >({});
  const [offlineEpisodes, setOfflineEpisodes] = useState<Set<number>>(
    new Set(),
  );
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const offlineScopeHash = getPodcastOfflineScope().scopeHash;

  const downloadTaskTitlesRef = useRef<Record<number, string>>({});
  const desktopDownloadTaskSyncReadyRef = useRef(false);
  const syncedDesktopDownloadTaskSignaturesRef = useRef<Map<string, string>>(
    new Map(),
  );
  const abortControllersRef = useRef<Record<number, AbortController>>({});

  useEffect(() => {
    if (!authReady) {
      return;
    }

    const abortControllers = abortControllersRef.current;
    setDownloadState({});

    void (async () => {
      const ids = await loadOfflineEpisodeIds(desktopRuntime, {
        allowBackendMetadataLookup,
      });
      if (desktopRuntime) {
        clearCompletedPendingDesktopDownloads(ids);
        const pending = readPendingDesktopDownloads();
        for (const record of Object.values(pending)) {
          downloadTaskTitlesRef.current[record.episodeId] = record.title;
        }
        setDownloadState((prev) => {
          const next = { ...prev };
          for (const record of Object.values(pending)) {
            if (ids.includes(record.episodeId)) {
              continue;
            }
            next[record.episodeId] = { status: "downloading", progress: 0 };
          }
          return next;
        });
      }
      setOfflineEpisodes(new Set(ids));
    })();
    getStorageEstimate().then(setStorageInfo);

    return () => {
      Object.values(abortControllers).forEach((controller) =>
        controller.abort(),
      );
    };
  }, [
    allowBackendMetadataLookup,
    authReady,
    desktopRuntime,
    offlineScopeHash,
    scopeRefreshKey,
  ]);

  useEffect(() => {
    if (!desktopRuntime) {
      return;
    }

    let cancelled = false;
    const syncTimer = setTimeout(() => {
      void (async () => {
        const desiredTasks = new Map<
          string,
          {
            title: string;
            category: "download";
            status: "in_progress" | "error";
            detail?: string;
          }
        >();

        for (const [episodeIdRaw, state] of Object.entries(downloadState)) {
          const episodeId = Number.parseInt(episodeIdRaw, 10);
          if (!Number.isFinite(episodeId) || episodeId <= 0) {
            continue;
          }

          const title =
            downloadTaskTitlesRef.current[episodeId] || `Episode ${episodeId}`;

          if (state.status === "downloading") {
            desiredTasks.set(`podcast:dl-${episodeId}`, {
              title,
              category: "download",
              status: "in_progress",
              detail: `${state.progress}%`,
            });
            continue;
          }

          if (state.status === "error") {
            desiredTasks.set(`podcast:dl-err-${episodeId}`, {
              title,
              category: "download",
              status: "error",
              detail: state.error || "failed",
            });
          }
        }

        if (!desktopDownloadTaskSyncReadyRef.current) {
          const existing = await listDesktopTasks();
          if (cancelled) {
            return;
          }

          for (const existingTask of existing) {
            if (
              !existingTask.id.startsWith("podcast:dl-") &&
              !existingTask.id.startsWith("podcast:dl-err-")
            ) {
              continue;
            }
            if (desiredTasks.has(existingTask.id)) {
              continue;
            }
            await removeDesktopTask(existingTask.id);
          }

          if (cancelled) {
            return;
          }

          syncedDesktopDownloadTaskSignaturesRef.current.clear();
          desktopDownloadTaskSyncReadyRef.current = true;
        }

        const nextSignatures = new Map<string, string>();

        for (const [taskId, task] of desiredTasks) {
          if (cancelled) {
            return;
          }

          const signature = `${task.title}|${task.category}|${task.status}|${task.detail || ""}`;
          nextSignatures.set(taskId, signature);

          if (
            syncedDesktopDownloadTaskSignaturesRef.current.get(taskId) ===
            signature
          ) {
            continue;
          }

          await upsertDesktopTask({
            id: taskId,
            title: task.title,
            category: task.category,
            status: task.status,
            detail: task.detail,
          });
        }

        for (const taskId of syncedDesktopDownloadTaskSignaturesRef.current.keys()) {
          if (cancelled) {
            return;
          }
          if (nextSignatures.has(taskId)) {
            continue;
          }
          await removeDesktopTask(taskId);
        }

        if (!cancelled) {
          syncedDesktopDownloadTaskSignaturesRef.current = nextSignatures;
        }
      })();
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(syncTimer);
    };
  }, [desktopRuntime, downloadState]);

  useEffect(() => {
    if (!desktopRuntime || !authReady) {
      return;
    }

    const hasPendingDesktopDownload = Object.values(downloadState).some(
      (state) => state.status === "downloading",
    );
    if (!hasPendingDesktopDownload) {
      return;
    }

    let cancelled = false;
    const interval = window.setInterval(() => {
      void (async () => {
        const ids = await loadOfflineEpisodeIds(desktopRuntime, {
          allowBackendMetadataLookup,
        });
        if (cancelled) {
          return;
        }
        clearCompletedPendingDesktopDownloads(ids);
        setOfflineEpisodes(new Set(ids));
        setDownloadState((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const episodeId of ids) {
            if (next[episodeId]?.status === "downloading") {
              delete next[episodeId];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      })();
    }, 5000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [
    allowBackendMetadataLookup,
    authReady,
    desktopRuntime,
    downloadState,
  ]);

  const resolvePodcastSubdirectory = useCallback((basePath: string): string => {
    const trimmed = basePath.trim().replace(/[\\/]+$/g, "");
    const lower = trimmed.toLowerCase();
    if (
      lower.endsWith("\\downloads\\podcasts") ||
      lower.endsWith("/downloads/podcasts")
    ) {
      return trimmed;
    }
    return `${trimmed}/downloads/podcasts`;
  }, []);

  const resolveDesktopDownloadDir = useCallback(async (): Promise<string> => {
    const configured = desktopContentDownloadDir?.trim();
    if (configured) {
      return resolvePodcastSubdirectory(configured);
    }

    const downloadsPath = await getDesktopSystemPath("downloads");
    if (!downloadsPath) {
      throw new Error("Desktop download directory is not available.");
    }

    updateDesktopContentDownloadDir(downloadsPath);
    return resolvePodcastSubdirectory(downloadsPath);
  }, [
    desktopContentDownloadDir,
    resolvePodcastSubdirectory,
    updateDesktopContentDownloadDir,
  ]);

  const cancelDownload = useCallback((episodeId: number) => {
    const controller = abortControllersRef.current[episodeId];
    if (controller) {
      controller.abort();
      delete abortControllersRef.current[episodeId];
      setDownloadState((prev) => {
        const next = { ...prev };
        delete next[episodeId];
        return next;
      });
    }
  }, []);

  const startDownload = useCallback(
    async (episode: PodcastDownloadEpisode) => {
      const episodeId = episode.id;

      if (offlineEpisodes.has(episodeId)) {
        console.warn("[Podcast] Episode already downloaded:", episodeId);
        return;
      }

      const controller = new AbortController();
      abortControllersRef.current[episodeId] = controller;
      downloadTaskTitlesRef.current[episodeId] = episode.title;
      if (desktopRuntime) {
        rememberPendingDesktopDownload(episode);
      }

      setDownloadState((prev) => ({
        ...prev,
        [episodeId]: { status: "downloading", progress: 0 },
      }));
      addToast("Downloading in background...", "info");

      try {
        const desktopDirectoryPath = desktopRuntime
          ? await resolveDesktopDownloadDir()
          : null;

        await downloadEpisodeForRuntime(
          desktopRuntime,
          episode,
          desktopDirectoryPath,
          (received: number, total: number) => {
            if (total <= 0) {
              return;
            }

            const progress = Math.max(
              0,
              Math.min(100, Math.round((received / total) * 100)),
            );
            setDownloadState((prev) => {
              const current = prev[episodeId];
              if (
                current?.status === "downloading" &&
                current.progress === progress
              ) {
                return prev;
              }
              return {
                ...prev,
                [episodeId]: { status: "downloading", progress },
              };
            });
          },
          controller.signal,
          useBackendAudioProxy,
        );

        setDownloadState((prev) => {
          const next = { ...prev };
          delete next[episodeId];
          return next;
        });
        setOfflineEpisodes((prev) => new Set([...prev, episodeId]));
        if (desktopRuntime) {
          forgetPendingDesktopDownload(episodeId);
        }
        if (desktopRuntime) {
          void cacheDesktopLocalPodcastEpisode(episode);
        }
        getStorageEstimate().then(setStorageInfo);
        addToast(`Downloaded "${episode.title}"`, "success");
      } catch (error) {
        if (controller.signal.aborted) {
          setDownloadState((prev) => {
            const next = { ...prev };
            delete next[episodeId];
            return next;
          });
          if (desktopRuntime) {
            forgetPendingDesktopDownload(episodeId);
          }
          return;
        }

        let errorMsg = getErrorMessage(error);
        if (
          error instanceof Error &&
          (error.name === "QuotaExceededError" ||
            errorMsg.toLowerCase().includes("quota"))
        ) {
          errorMsg = "Storage full. Please free up space.";
        }

        setDownloadState((prev) => ({
          ...prev,
          [episodeId]: { status: "error", progress: 0, error: errorMsg },
        }));
        if (desktopRuntime) {
          forgetPendingDesktopDownload(episodeId);
        }
        addToast(`Download failed: ${errorMsg}`, "error");
        console.error("[Download] Failed:", error);
      } finally {
        delete abortControllersRef.current[episodeId];
      }
    },
    [
      offlineEpisodes,
      addToast,
      desktopRuntime,
      resolveDesktopDownloadDir,
      useBackendAudioProxy,
    ],
  );

  const removeDownload = useCallback(
    async (episodeId: number, audioUrl: string) => {
      const success = await removeOfflineEpisodeForRuntime(
        desktopRuntime,
        episodeId,
        audioUrl,
      );

      if (success) {
        if (desktopRuntime) {
          forgetPendingDesktopDownload(episodeId);
        }
        setOfflineEpisodes((prev) => {
          const next = new Set(prev);
          next.delete(episodeId);
          return next;
        });
        setDownloadState((prev) => {
          const next = { ...prev };
          delete next[episodeId];
          return next;
        });
        getStorageEstimate().then(setStorageInfo);
      }
      return success;
    },
    [desktopRuntime],
  );

  const clearAllDownloads = useCallback(async () => {
    const success = await clearOfflineForRuntime(desktopRuntime);
    if (success) {
      if (desktopRuntime) {
        writePendingDesktopDownloads({});
      }
      setOfflineEpisodes(new Set());
      setDownloadState({});
      getStorageEstimate().then(setStorageInfo);
    }
    return success;
  }, [desktopRuntime]);

  return {
    downloadState,
    offlineEpisodes,
    storageInfo,
    startDownload,
    cancelDownload,
    removeDownload,
    clearAllDownloads,
  };
};
