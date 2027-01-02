import { useCallback, useEffect, useRef, useState } from "react";
import { authService, AuthRuntimeChangedError } from "@noquitlingo/api";
import { resolvePodcastReadEpisode } from "@noquitlingo/shared/local-data";
import {
  INSECURE_PODCAST_AUDIO,
  isInsecurePodcastAudioError,
} from "@noquitlingo/shared/podcast-media";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  podcastActivity,
  podcastTaskActivity,
  removePodcastBackgroundTask,
  type ActivityResourceRef,
} from "@noquitlingo/shared/current-activity";
import { getActivityPlatform } from "../../currentActivity/platform";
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
import { getDesktopAudioScopeDigest } from "../../utils/desktopAudioLibrary";
import { cacheDesktopLocalPodcastEpisode } from "../../utils/podcastLocalAdapter";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";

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
  errorCode?: string;
  retryable?: boolean;
}

export interface StorageInfo {
  used: number;
  quota: number;
  usedMB: string;
  quotaMB: string;
}

const PENDING_DESKTOP_DOWNLOADS_KEY =
  "noquitlingo.podcast.pendingDesktopDownloads.v2";
const DOWNLOAD_ACTIVITY_SOURCE_ID = "web:podcast-download-manager";
const DOWNLOAD_PROGRESS_INTERVAL_MS = 250;

function pendingDesktopDownloadsKey(): string | null {
  const scope = authService.getSessionScope();
  return scope
    ? `${PENDING_DESKTOP_DOWNLOADS_KEY}::${encodeURIComponent(scope)}`
    : null;
}

type PendingDesktopDownloadRecord = {
  episodeId: number;
  title: string;
  updatedAt: string;
};

function readPendingDesktopDownloads(): Record<
  string,
  PendingDesktopDownloadRecord
> {
  try {
    const key = pendingDesktopDownloadsKey();
    if (!key) return {};
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") {
      return {};
    }

    const records: Record<string, PendingDesktopDownloadRecord> = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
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
          typeof rawRecord.title === "string" ? rawRecord.title.trim() : "",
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
    const key = pendingDesktopDownloadsKey();
    if (!key) return;
    localStorage.setItem(key, JSON.stringify(records));
  } catch {
    // Pending download recovery is best-effort.
  }
}

function rememberPendingDesktopDownload(
  episode: PodcastDownloadEpisode,
  updatedAt = new Date().toISOString(),
): void {
  const records = readPendingDesktopDownloads();
  records[String(episode.id)] = {
    episodeId: episode.id,
    title: episode.title.trim(),
    updatedAt,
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

function createDownloadActivityRef(
  episode: Pick<PodcastDownloadEpisode, "id" | "title">,
  startedAt = new Date().toISOString(),
) {
  const attemptStartedAt = Number.isFinite(Date.parse(startedAt))
    ? startedAt
    : new Date().toISOString();
  return {
    taskId: `podcast-download:${episode.id}:${Date.parse(attemptStartedAt)}`,
    platform: getActivityPlatform(),
    sourceId: DOWNLOAD_ACTIVITY_SOURCE_ID,
    resource: {
      type: "podcast_episode",
      id: String(episode.id),
      title: episode.title,
    } satisfies ActivityResourceRef,
  };
}

interface UsePodcastDownloadManagerParams {
  desktopRuntime: boolean;
  authReady: boolean;
  scopeRefreshKey: string;
  desktopContentDownloadDir?: string;
  useBackendAudioProxy?: boolean;
  localOnly?: boolean;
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
  localOnly = false,
  allowBackendMetadataLookup = true,
  updateDesktopContentDownloadDir,
  addToast,
}: UsePodcastDownloadManagerParams) => {
  const { formatMessage, t } = useI18n();
  const [downloadState, setDownloadState] = useState<
    Record<number, DownloadItemState>
  >({});
  const [offlineEpisodes, setOfflineEpisodes] = useState<Set<number>>(
    new Set(),
  );
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const offlineScopeHash = authService.getSessionScope();
  const [offlineRefreshVersion, setOfflineRefreshVersion] = useState(0);
  const [offlineIndexResult, setOfflineIndexResult] = useState<{
    key: string;
    failed: boolean;
  } | null>(null);
  const offlineIndexKey = JSON.stringify([
    offlineScopeHash,
    scopeRefreshKey,
    desktopRuntime,
    allowBackendMetadataLookup,
    offlineRefreshVersion,
  ]);
  const offlineEpisodesLoading =
    !authReady || offlineIndexResult?.key !== offlineIndexKey;
  const offlineEpisodesError =
    !offlineEpisodesLoading && offlineIndexResult?.failed === true;
  const reloadOfflineEpisodes = useCallback(() => {
    setOfflineRefreshVersion((version) => version + 1);
  }, []);

  const downloadTaskTitlesRef = useRef<Record<number, string>>({});
  const downloadActivityProgressRef = useRef<Record<number, number>>({});
  const progressTimer = useRef<number | null>(null);

  // The whole feed consumes downloadState. A render for every IPC percentage
  // can starve the next episode's metadata and file requests. Share one timer
  // across transfers; starts and terminal states still publish immediately.
  const scheduleProgressRender = useCallback((isCurrent: () => boolean) => {
    if (progressTimer.current !== null) return;
    progressTimer.current = window.setTimeout(() => {
      progressTimer.current = null;
      if (!isCurrent()) return;
      const updates = Object.entries(downloadActivityProgressRef.current);
      if (!updates.length) return;
      setDownloadState((prev) => {
        let next = prev;
        for (const [id, progress] of updates) {
          const episodeId = Number(id);
          const state = prev[episodeId];
          if (state?.status !== "downloading" || state.progress === progress)
            continue;
          if (next === prev) next = { ...prev };
          next[episodeId] = { ...state, progress };
        }
        return next;
      });
    }, DOWNLOAD_PROGRESS_INTERVAL_MS);
  }, []);

  const downloadActivityRefs = useRef<
    Record<
      number,
      {
        taskId: string;
        platform: ReturnType<typeof getActivityPlatform>;
        sourceId: string;
        resource: ActivityResourceRef;
      }
    >
  >({});
  const desktopDownloadTaskSyncReadyRef = useRef(false);
  const syncedDesktopDownloadTaskSignaturesRef = useRef<Map<string, string>>(
    new Map(),
  );
  const abortControllersRef = useRef<Record<number, AbortController>>({});
  const feedbackRef = useRef({ addToast, t });
  useEffect(() => {
    feedbackRef.current = { addToast, t };
  }, [addToast, t]);
  const reportIndexFailure = useCallback((error: unknown) => {
    if (
      error instanceof AuthRuntimeChangedError ||
      (error instanceof Error && error.name === "AbortError")
    )
      return;
    feedbackRef.current.addToast(
      feedbackRef.current.t("podcast:player.download.failedMessage"),
      "error",
    );
  }, []);

  useEffect(() => {
    if (!authReady) {
      return;
    }

    const abortControllers = abortControllersRef.current;
    const isRuntimeCurrent = authService.captureRuntimeGuard();
    let cancelled = false;
    const isCurrent = () => !cancelled && isRuntimeCurrent();
    setDownloadState({});
    setOfflineEpisodes(new Set());
    setOfflineIndexResult(null);
    downloadTaskTitlesRef.current = {};
    downloadActivityRefs.current = {};
    downloadActivityProgressRef.current = {};
    desktopDownloadTaskSyncReadyRef.current = false;
    syncedDesktopDownloadTaskSignaturesRef.current.clear();

    let publishedRetained = false;
    void (async () => {
      const ids = await loadOfflineEpisodeIds(desktopRuntime, {
        allowBackendMetadataLookup,
        onRetained: (retainedIds) => {
          if (!isCurrent()) return;
          publishedRetained = true;
          setOfflineEpisodes(new Set(retainedIds));
          setOfflineIndexResult({ key: offlineIndexKey, failed: false });
        },
      });
      if (!isCurrent()) return;
      if (desktopRuntime) {
        clearCompletedPendingDesktopDownloads(ids);
        const pending = readPendingDesktopDownloads();
        for (const record of Object.values(pending)) {
          const title =
            record.title ||
            t("podcast:labels.episodeFallback", { id: record.episodeId });
          downloadTaskTitlesRef.current[record.episodeId] = title;
          if (ids.includes(record.episodeId)) continue;
          const activityRef = createDownloadActivityRef(
            { id: record.episodeId, title },
            record.updatedAt,
          );
          downloadActivityRefs.current[record.episodeId] = activityRef;
          podcastTaskActivity.downloadProgress({
            ...activityRef,
            progress: 0,
            stage: "downloading",
          });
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
      setOfflineIndexResult({ key: offlineIndexKey, failed: false });
    })().catch((error) => {
      if (!isCurrent()) return;
      reportIndexFailure(error);
      if (!publishedRetained) {
        setOfflineIndexResult({ key: offlineIndexKey, failed: true });
      }
    });
    void getStorageEstimate()
      .then((info) => {
        if (isCurrent()) setStorageInfo(info);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      if (progressTimer.current !== null) {
        window.clearTimeout(progressTimer.current);
        progressTimer.current = null;
      }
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
    offlineIndexKey,
    t,
    reportIndexFailure,
  ]);

  useEffect(() => {
    if (!desktopRuntime) {
      return;
    }

    let cancelled = false;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () => !cancelled && runtimeCurrent();
    const syncTimer = setTimeout(() => {
      void (async () => {
        const taskPrefix = `podcast:dl-v2-${await getDesktopAudioScopeDigest()}-`;
        if (!isCurrent()) return;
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
            downloadTaskTitlesRef.current[episodeId] ||
            t("podcast:labels.episodeFallback", { id: episodeId });

          if (state.status === "downloading") {
            desiredTasks.set(`${taskPrefix}${episodeId}`, {
              title,
              category: "download",
              status: "in_progress",
              detail: `${state.progress}%`,
            });
            continue;
          }

          if (state.status === "error") {
            desiredTasks.set(`${taskPrefix}err-${episodeId}`, {
              title,
              category: "download",
              status: "error",
              detail: state.error || t("podcast:player.download.failedTitle"),
            });
          }
        }

        if (!desktopDownloadTaskSyncReadyRef.current) {
          const existing = await listDesktopTasks();
          if (!isCurrent()) {
            return;
          }

          for (const existingTask of existing) {
            if (!existingTask.id.startsWith(taskPrefix)) {
              continue;
            }
            if (desiredTasks.has(existingTask.id)) {
              continue;
            }
            await removeDesktopTask(existingTask.id);
            if (!isCurrent()) return;
          }

          if (!isCurrent()) {
            return;
          }

          syncedDesktopDownloadTaskSignaturesRef.current.clear();
          desktopDownloadTaskSyncReadyRef.current = true;
        }

        const nextSignatures = new Map<string, string>();

        for (const [taskId, task] of desiredTasks) {
          if (!isCurrent()) {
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
          if (!isCurrent()) {
            return;
          }
          if (nextSignatures.has(taskId)) {
            continue;
          }
          await removeDesktopTask(taskId);
        }

        if (isCurrent()) {
          syncedDesktopDownloadTaskSignaturesRef.current = nextSignatures;
        }
      })().catch((error) => {
        if (isCurrent()) reportIndexFailure(error);
      });
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(syncTimer);
    };
  }, [desktopRuntime, downloadState, offlineScopeHash, reportIndexFailure, t]);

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
    const runtimeCurrent = authService.captureRuntimeGuard();
    let reading = false;
    const interval = window.setInterval(() => {
      if (reading || !runtimeCurrent()) return;
      reading = true;
      void (async () => {
        const ids = await loadOfflineEpisodeIds(desktopRuntime, {
          allowBackendMetadataLookup,
        });
        if (cancelled || !runtimeCurrent()) {
          return;
        }
        clearCompletedPendingDesktopDownloads(ids);
        setOfflineEpisodes(new Set(ids));
        for (const episodeId of ids) {
          const activityRef = downloadActivityRefs.current[episodeId];
          if (!activityRef) continue;
          podcastTaskActivity.downloadCompleted(activityRef);
          delete downloadActivityRefs.current[episodeId];
          delete downloadActivityProgressRef.current[episodeId];
        }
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
      })()
        .catch((error) => {
          if (!cancelled && runtimeCurrent()) reportIndexFailure(error);
        })
        .finally(() => {
          reading = false;
        });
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
    offlineScopeHash,
    reportIndexFailure,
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
      throw Object.assign(new Error("desktop_download_directory_unavailable"), {
        code: "desktop_download_directory_unavailable",
      });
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
    }
    // Failed transfers no longer have a controller. Dismiss the task without
    // deleting saved audio or interfering with a restored desktop transfer.
    setDownloadState((prev) => {
      if (!controller && prev[episodeId]?.status !== "error") return prev;
      const next = { ...prev };
      delete next[episodeId];
      return next;
    });
  }, []);

  const startDownload = useCallback(
    async (
      episode: PodcastDownloadEpisode,
      metadata: "current" | "saved" = "current",
    ) => {
      const isCurrent = authService.captureRuntimeGuard();
      const episodeId = episode.id;

      if (offlineEpisodes.has(episodeId)) {
        return;
      }

      const controller = new AbortController();
      const startedAt = new Date().toISOString();
      const activityRef = createDownloadActivityRef(episode, startedAt);
      abortControllersRef.current[episodeId] = controller;
      downloadActivityRefs.current[episodeId] = activityRef;
      downloadTaskTitlesRef.current[episodeId] = episode.title;
      if (desktopRuntime) {
        rememberPendingDesktopDownload(episode, startedAt);
      }
      podcastTaskActivity.downloadStarted({
        ...activityRef,
        occurredAt: startedAt,
        operation: "download",
        stage: "downloading",
        progress: 0,
      });

      setDownloadState((prev) => ({
        ...prev,
        [episodeId]: { status: "downloading", progress: 0 },
      }));

      try {
        const desktopDirectoryPath = desktopRuntime
          ? await resolveDesktopDownloadDir()
          : null;
        if (!isCurrent()) return;

        // The feed has already resolved its download action. A favorite or
        // retry is only a saved row; never download a projected URL.
        if (metadata === "saved") {
          const current = await resolvePodcastReadEpisode(episodeId, {
            intent: "fresh",
            scope: authService.getSessionScope() ?? "",
            signal: controller.signal,
            proxyPlaybackEnabled: useBackendAudioProxy,
            localOnly,
            isCurrent,
          });
          if (!isCurrent() || controller.signal.aborted) return;
          episode = current.episode;
        }
        await downloadEpisodeForRuntime(
          desktopRuntime,
          episode,
          desktopDirectoryPath,
          (received: number, total: number) => {
            if (!isCurrent() || controller.signal.aborted || total <= 0) {
              return;
            }

            const progress = Math.max(
              0,
              Math.min(100, Math.round((received / total) * 100)),
            );
            if (downloadActivityProgressRef.current[episodeId] === progress) {
              return;
            }
            downloadActivityProgressRef.current[episodeId] = progress;
            podcastTaskActivity.downloadProgress({
              ...activityRef,
              progress: progress / 100,
              stage: "downloading",
            });
            scheduleProgressRender(isCurrent);
          },
          controller.signal,
          useBackendAudioProxy,
          localOnly,
        );
        if (!isCurrent()) return;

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
        void getStorageEstimate()
          .then((info) => {
            if (isCurrent()) setStorageInfo(info);
          })
          .catch(() => undefined);
        podcastTaskActivity.downloadCompleted(activityRef);
        delete downloadActivityRefs.current[episodeId];
        delete downloadActivityProgressRef.current[episodeId];
        addToast(
          t("podcast:downloads.downloaded", { title: episode.title }),
          "success",
        );
      } catch (error) {
        if (!isCurrent() || error instanceof AuthRuntimeChangedError) return;
        if (controller.signal.aborted) {
          setDownloadState((prev) => {
            const next = { ...prev };
            delete next[episodeId];
            return next;
          });
          if (desktopRuntime) {
            forgetPendingDesktopDownload(episodeId);
          }
          podcastTaskActivity.downloadCancelled(activityRef);
          delete downloadActivityRefs.current[episodeId];
          delete downloadActivityProgressRef.current[episodeId];
          return;
        }

        const rawErrorMessage =
          error instanceof Error ? error.message.toLowerCase() : "";
        const storageFull =
          error instanceof Error &&
          (error.name === "QuotaExceededError" ||
            rawErrorMessage.includes("quota"));
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:player.download.failedTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:player.download.failedMessage",
            ),
          },
          { operation: "podcast.download.save" },
        );
        const insecureAudio = isInsecurePodcastAudioError(error);
        const errorMsg = storageFull
          ? t("podcast:downloads.storageFull")
          : formatMessage(feedback.messageDescriptor);

        setDownloadState((prev) => ({
          ...prev,
          [episodeId]: {
            status: "error",
            progress: 0,
            error: errorMsg,
            errorCode: insecureAudio ? INSECURE_PODCAST_AUDIO : undefined,
            retryable: !insecureAudio,
          },
        }));
        if (desktopRuntime) {
          forgetPendingDesktopDownload(episodeId);
        }
        podcastTaskActivity.downloadFailed({
          ...activityRef,
          errorCode: insecureAudio
            ? INSECURE_PODCAST_AUDIO
            : storageFull
              ? "storage_quota_exceeded"
              : "download_failed",
        });
        delete downloadActivityRefs.current[episodeId];
        delete downloadActivityProgressRef.current[episodeId];
        addToast(errorMsg, "error");
      } finally {
        if (abortControllersRef.current[episodeId] === controller)
          delete abortControllersRef.current[episodeId];
      }
    },
    [
      offlineEpisodes,
      addToast,
      desktopRuntime,
      formatMessage,
      resolveDesktopDownloadDir,
      scheduleProgressRender,
      t,
      useBackendAudioProxy,
      localOnly,
    ],
  );

  const removeDownload = useCallback(
    async (episodeId: number, audioUrl: string) => {
      const isCurrent = authService.captureRuntimeGuard();
      const success = await removeOfflineEpisodeForRuntime(
        desktopRuntime,
        episodeId,
        audioUrl,
      );
      if (!isCurrent()) return false;

      if (success) {
        if (desktopRuntime) {
          forgetPendingDesktopDownload(episodeId);
        }
        const activityRef = downloadActivityRefs.current[episodeId];
        if (activityRef) {
          removePodcastBackgroundTask(activityRef.taskId);
          delete downloadActivityRefs.current[episodeId];
          delete downloadActivityProgressRef.current[episodeId];
        }
        podcastActivity.downloadRemoved({
          sourceId: DOWNLOAD_ACTIVITY_SOURCE_ID,
          resource: {
            type: "podcast_episode",
            id: String(episodeId),
            title: downloadTaskTitlesRef.current[episodeId],
          },
        });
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
        void getStorageEstimate()
          .then((info) => {
            if (isCurrent()) setStorageInfo(info);
          })
          .catch(() => undefined);
      }
      return success;
    },
    [desktopRuntime],
  );

  const clearAllDownloads = useCallback(async () => {
    const isCurrent = authService.captureRuntimeGuard();
    const removedIds = new Set(offlineEpisodes);
    const removedCount = removedIds.size;
    const success = await clearOfflineForRuntime(desktopRuntime);
    if (!isCurrent()) return false;
    if (success) {
      if (desktopRuntime) {
        removedIds.forEach(forgetPendingDesktopDownload);
      }
      for (const episodeId of removedIds) {
        const activityRef = downloadActivityRefs.current[episodeId];
        if (activityRef) removePodcastBackgroundTask(activityRef.taskId);
        delete downloadActivityRefs.current[episodeId];
        delete downloadActivityProgressRef.current[episodeId];
      }
      podcastActivity.downloadsCleared({
        sourceId: DOWNLOAD_ACTIVITY_SOURCE_ID,
        resource: {
          type: "podcast_download_collection",
          id: offlineScopeHash || "unavailable",
        },
        removedCount,
      });
      setOfflineEpisodes(
        (previous) =>
          new Set([...previous].filter((id) => !removedIds.has(id))),
      );
      setDownloadState((previous) =>
        Object.fromEntries(
          Object.entries(previous).filter(
            ([id]) => !removedIds.has(Number(id)),
          ),
        ),
      );
      void getStorageEstimate()
        .then((info) => {
          if (isCurrent()) setStorageInfo(info);
        })
        .catch(() => undefined);
    }
    return success;
  }, [desktopRuntime, offlineEpisodes, offlineScopeHash]);

  return {
    downloadState,
    offlineEpisodes,
    offlineEpisodesLoading,
    offlineEpisodesError,
    reloadOfflineEpisodes,
    storageInfo,
    startDownload,
    cancelDownload,
    removeDownload,
    clearAllDownloads,
  };
};
