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
