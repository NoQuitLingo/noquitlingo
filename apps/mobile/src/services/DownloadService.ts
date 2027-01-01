import {
  getInfoAsync,
  makeDirectoryAsync,
  deleteAsync,
  createDownloadResumable,
  documentDirectory,
  type DownloadResumable,
  type DownloadProgressData,
} from "expo-file-system/legacy";
import { useDownloadStore } from "@noquitlingo/store";
import { authService, type PodcastEpisode } from "@noquitlingo/api";
import {
  assertSecurePodcastAudioUrl,
  INSECURE_PODCAST_AUDIO,
  InsecurePodcastAudioError,
  isInsecurePodcastAudioError,
} from "@noquitlingo/shared/podcast-media";
import { playMobileHaptic } from "../lib/mobileHaptics";
import { message as describeMessage } from "@noquitlingo/i18n";
import {
  podcastActivity,
  podcastTaskActivity,
  type ActivityResourceRef,
} from "@noquitlingo/shared/current-activity";
import { showNativeNotice } from "../components/ui/nativeNotice";
import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import {
  getScopedPodcastActiveDownload,
  getScopedPodcastDownload,
} from "../features/podcast/downloadScope";
import { buildPodcastBackendProxyPlaybackUri } from "../utils/podcastProxyUrl";
import { canUsePodcastAudioRelay } from "../utils/podcastAudioRelay";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";

const PODCAST_DIR = documentDirectory + "podcasts/";
const DOWNLOAD_PROGRESS_MIN_UPDATE_INTERVAL_MS = 500;
const DOWNLOAD_PROGRESS_MIN_DELTA = 0.005;
const DOWNLOAD_PROGRESS_MAX_SILENCE_MS = 2000;

const hashScopeId = (value: string) => {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash << 5) - hash + value.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
};

const buildDownloadKey = (scopeId: string, episodeId: number) =>
  `${scopeId}:${episodeId}`;

const MOBILE_DOWNLOAD_ACTIVITY_SOURCE_ID = "mobile:podcast-download-manager";

type MobileDownloadActivityRef = {
  taskId: string;
  platform: "mobile";
  sourceId: string;
  resource: ActivityResourceRef;
};

function createMobileDownloadActivityRef(
  scopeId: string,
  episode: Pick<PodcastEpisode, "id" | "title">,
  attemptId: string | number,
): MobileDownloadActivityRef {
  return {
    taskId: `podcast-download:${hashScopeId(scopeId)}:${episode.id}:${attemptId}`,
    platform: "mobile",
    sourceId: MOBILE_DOWNLOAD_ACTIVITY_SOURCE_ID,
    resource: {
      type: "podcast_episode",
      id: String(episode.id),
      title: episode.title,
    },
  };
}

class DownloadService {
  private downloadResumables: Record<string, DownloadResumable> = {};
  private downloadAttemptTokens: Record<string, number> = {};
  private downloadCleanupPromises: Record<string, Promise<void>> = {};
  private downloadActivityRefs: Record<string, MobileDownloadActivityRef> = {};
  private nextDownloadAttemptToken = 1;

  private async getDownloadScope() {
    return getActiveMobilePersistenceScope();
  }

  private async ensurePodcastDirectory(scopeId: string) {
    const scopedDir = `${PODCAST_DIR}${hashScopeId(scopeId)}/`;
    const dirInfo = await getInfoAsync(scopedDir);
    if (!dirInfo.exists) {
      await makeDirectoryAsync(scopedDir, { intermediates: true });
    }
    return scopedDir;
  }

  async init() {
    // Ensure podcast directory exists
    const dirInfo = await getInfoAsync(PODCAST_DIR);
    if (!dirInfo.exists) {
      await makeDirectoryAsync(PODCAST_DIR, { intermediates: true });
    }

    // Handle orphaned active downloads from previous session
    // After app reload, any "downloading" items are now stale (network connection lost)
    // Mark them as "paused" so user can retry
    const store = useDownloadStore.getState();
    const activeDownloads = Object.values(store.activeDownloads);

    for (const item of activeDownloads) {
      if (item.status === "downloading") {
        store.updateActiveDownload(
          item.episodeId,
          {
            status: "paused",
            error: "app_restarted",
            scopeId: item.scopeId,
          },
          item.scopeId,
        );
      }
      if (
        item.episode &&
        (item.status === "downloading" || item.status === "paused")
      ) {
        const scopeId = item.scopeId || "legacy";
        const key = buildDownloadKey(scopeId, item.episodeId);
        const activityRef = createMobileDownloadActivityRef(
          scopeId,
          item.episode,
          "restored",
        );
        this.downloadActivityRefs[key] = activityRef;
        podcastTaskActivity.downloadProgress({
          ...activityRef,
          progress: item.progress,
          stage: "paused",
        });
      }
    }
  }

  /**
   * Retry a paused/failed download
   */
  async retryDownload(episodeId: number, feedback = false) {
    const store = useDownloadStore.getState();
    const scope = await this.getDownloadScope();
    const activeDownload = getScopedPodcastActiveDownload(
      store.activeDownloads,
      episodeId,
      scope.scopeId,
    );

    if (!activeDownload?.episode) {
      showNativeNotice({
        title: describeMessage("podcast:player.download.unavailableTitle"),
        message: describeMessage(
          "podcast:player.download.missingDetailsMessage",
        ),
        tone: "warning",
        dedupeKey: `podcast-download-retry-missing:${episodeId}`,
      });
      return;
    }

    // Remove old active download and start fresh
    store.removeActiveDownload(episodeId, scope.scopeId);
    await this.downloadEpisode(activeDownload.episode, feedback);
  }

  async downloadEpisode(
    episode: PodcastEpisode,
    feedback = false,
    expectedScopeId?: string,
  ) {
    // Only explicit Download/Retry entry points opt in. Intensive preparation,
    // restored tasks and ordinary progress publication must remain silent.
    const runtimeCurrent = authService.captureRuntimeGuard();
    const scope = await this.getDownloadScope();
    const scopeId = scope.scopeId;
    const downloadKey = buildDownloadKey(scopeId, episode.id);

    const pendingCleanup = this.downloadCleanupPromises[downloadKey];
    if (pendingCleanup) {
      await pendingCleanup;
    }

    if (!runtimeCurrent() || (expectedScopeId && scopeId !== expectedScopeId))
      return;
    const store = useDownloadStore.getState();

    if (
      getScopedPodcastDownload(store.downloads, episode.id, scopeId) ||
      getScopedPodcastActiveDownload(store.activeDownloads, episode.id, scopeId)
    ) {
      return;
    }

    const attemptToken = this.nextDownloadAttemptToken;
    this.nextDownloadAttemptToken += 1;
    this.downloadAttemptTokens[downloadKey] = attemptToken;
    const activityRef = createMobileDownloadActivityRef(
      scopeId,
      episode,
      `${Date.now()}-${attemptToken}`,
    );
    this.downloadActivityRefs[downloadKey] = activityRef;

    // Mark active before native filesystem preflight so the tapped row reacts immediately.
    store.updateActiveDownload(
      episode.id,
      {
        episode,
        status: "downloading",
        progress: 0,
        scopeId,
      },
      scopeId,
    );
    podcastTaskActivity.downloadStarted({
      ...activityRef,
      operation: "download",
      stage: "downloading",
      progress: 0,
    });
    let lastProgressUpdateAt = Date.now();
    let lastPublishedProgress = 0;

    const isCurrentDownloadAttempt = () =>
      this.downloadAttemptTokens[downloadKey] === attemptToken;

    const isDownloadStillActive = () =>
      isCurrentDownloadAttempt() &&
      Boolean(
        getScopedPodcastActiveDownload(
          useDownloadStore.getState().activeDownloads,
          episode.id,
          scopeId,
        ),
      );

    const publishProgress = (rawProgress: number, force = false) => {
      if (!Number.isFinite(rawProgress)) {
        return false;
      }

      if (!isDownloadStillActive()) {
        return false;
      }

      const progress = Math.max(0, Math.min(1, rawProgress));
      const now = Date.now();

      if (!force) {
        const elapsed = now - lastProgressUpdateAt;
        const progressDelta = Math.abs(progress - lastPublishedProgress);
        if (
          elapsed < DOWNLOAD_PROGRESS_MIN_UPDATE_INTERVAL_MS ||
          (progressDelta < DOWNLOAD_PROGRESS_MIN_DELTA &&
            elapsed < DOWNLOAD_PROGRESS_MAX_SILENCE_MS)
        ) {
          return false;
        }
      }

      store.updateActiveDownload(episode.id, { progress, scopeId }, scopeId);
      podcastTaskActivity.downloadProgress({
        ...activityRef,
        progress,
        stage: "downloading",
      });
      lastPublishedProgress = progress;
      lastProgressUpdateAt = now;
      return true;
    };

    try {
      if (episode.audio_url) assertSecurePodcastAudioUrl(episode.audio_url);
      const podcastDir = await this.ensurePodcastDirectory(scopeId);
      if (!isDownloadStillActive()) {
        return;
      }

      const localPath = podcastDir + `${episode.id}.mp3`;
      const callback = (downloadProgress: DownloadProgressData) => {
        const expected = downloadProgress.totalBytesExpectedToWrite;
        if (!expected || expected <= 0) {
          return;
        }

        const progress = downloadProgress.totalBytesWritten / expected;
        publishProgress(progress);
      };

      const isRelayRequestCurrent = () =>
        runtimeCurrent() && isDownloadStillActive();
      const useRelay = await canUsePodcastAudioRelay(isRelayRequestCurrent);
      const relayUri =
        useRelay && isRelayRequestCurrent()
          ? await buildPodcastBackendProxyPlaybackUri(episode.id)
          : null;
      if (!isDownloadStillActive()) {
        return;
      }

      const downloadUri =
        relayUri && runtimeCurrent() ? relayUri : episode.audio_url;
      if (!downloadUri) {
        throw new Error("Episode audio URL is missing");
      }

      const downloadResumable = createDownloadResumable(
        downloadUri,
        localPath,
        {},
        callback,
      );

      this.downloadResumables[downloadKey] = downloadResumable;

      const result = await downloadResumable.downloadAsync();
      if (result) {
        if (!isDownloadStillActive()) {
          return;
        }

        // `downloadAsync` does not throw on HTTP errors — a 401 from the
        // podcast proxy (expired access token, etc.) silently writes the
        // ~144-byte JSON error body to disk as if it were the mp3. Reject
        // anything that is not a clean 200 so the user never ends up with
        // a poisoned file in their offline downloads.
        if (result.status !== 200) {
          try {
            await deleteAsync(result.uri, { idempotent: true });
          } catch (cleanupError) {
            reportMobileActionFailure(cleanupError, {
              operation: "podcast.download.invalid_file_cleanup",
              severity: "warning",
            });
          }
          if (
            Object.entries(result.headers || {}).some(
              ([name, value]) =>
                name.toLowerCase() === "x-podcast-error-code" &&
                value === INSECURE_PODCAST_AUDIO,
            )
          ) {
            throw new InsecurePodcastAudioError();
          }
          throw Object.assign(
            new Error("The download could not be completed."),
            {
              code: "download_http_error",
              status: result.status,
            },
          );
        }

        // Complete - get actual file size from filesystem
        let size = 0;
        try {
          const fileInfo = await getInfoAsync(result.uri);
          if (fileInfo.exists && "size" in fileInfo) {
            size = fileInfo.size;
          }
        } catch {
          // Fallback to Content-Length header if available
          if (result.headers && result.headers["Content-Length"]) {
            size = parseInt(result.headers["Content-Length"], 10);
          }
        }

        if (!publishProgress(1, true)) {
          return;
        }
        // Server transcription can finish before the audio transfer. Keep the
        // latest episode state rather than the snapshot from the initial tap.
        const active = getScopedPodcastActiveDownload(
          useDownloadStore.getState().activeDownloads,
          episode.id,
          scopeId,
        );
        store.addDownload(
          active?.episode ?? episode,
          result.uri,
          size,
          scopeId,
        );
        store.removeActiveDownload(episode.id, scopeId);
        podcastTaskActivity.downloadCompleted(activityRef);
        if (feedback) playMobileHaptic("complete", runtimeCurrent);
        delete this.downloadActivityRefs[downloadKey];
      }
    } catch (error) {
      if (isDownloadStillActive()) {
        const diagnostics = reportMobileActionFailure(error, {
          operation: "podcast.download",
        });
        const insecure = isInsecurePodcastAudioError(error);
        // A rejected HTTP response is not evidence that the device lost its connection.
        const connectionFailed =
          diagnostics.category === "connection" &&
          diagnostics.code !== "download_http_error";
        const failureCode = insecure
          ? INSECURE_PODCAST_AUDIO
          : connectionFailed
            ? "connection_interrupted"
            : "download_failed";
        store.updateActiveDownload(
          episode.id,
          { status: "error", error: failureCode, scopeId },
          scopeId,
        );
        podcastTaskActivity.downloadFailed({
          ...activityRef,
          errorCode: insecure ? INSECURE_PODCAST_AUDIO : "download_failed",
        });
        if (feedback) playMobileHaptic("error", runtimeCurrent);
        showNativeNotice({
          ...(insecure || connectionFailed
            ? { title: describeMessage("podcast:player.download.failedTitle") }
            : {}),
          message: describeMessage(
            insecure
              ? "podcast:audioSecurity.message"
              : connectionFailed
                ? "podcast:player.download.failedMessage"
                : "podcast:player.download.failedNotice",
          ),
          tone: "warning",
          dedupeKey: `podcast-download-failed:${episode.id}`,
        });
        delete this.downloadActivityRefs[downloadKey];
      }
    } finally {
      if (isCurrentDownloadAttempt()) {
        delete this.downloadAttemptTokens[downloadKey];
        delete this.downloadResumables[downloadKey];
      }
    }
  }

  async pauseDownload(episodeId: number) {
    const scope = await this.getDownloadScope();
    const resumable =
      this.downloadResumables[buildDownloadKey(scope.scopeId, episodeId)];
    if (resumable) {
      await resumable.pauseAsync();
      const store = useDownloadStore.getState();
      store.updateActiveDownload(
        episodeId,
        { status: "paused", scopeId: scope.scopeId },
        scope.scopeId,
      );
      const activityRef =
        this.downloadActivityRefs[buildDownloadKey(scope.scopeId, episodeId)];
      const activeDownload = getScopedPodcastActiveDownload(
        store.activeDownloads,
        episodeId,
        scope.scopeId,
      );
      if (activityRef) {
        podcastTaskActivity.downloadProgress({
          ...activityRef,
          progress: activeDownload?.progress ?? 0,
          stage: "paused",
        });
      }
    }
  }

  async resumeDownload(episodeId: number) {
    const scope = await this.getDownloadScope();
    const resumable =
      this.downloadResumables[buildDownloadKey(scope.scopeId, episodeId)];
    if (resumable) {
      await resumable.resumeAsync();
      const store = useDownloadStore.getState();
      store.updateActiveDownload(
        episodeId,
        { status: "downloading", scopeId: scope.scopeId },
        scope.scopeId,
      );
      const activityRef =
        this.downloadActivityRefs[buildDownloadKey(scope.scopeId, episodeId)];
      const activeDownload = getScopedPodcastActiveDownload(
        store.activeDownloads,
        episodeId,
        scope.scopeId,
      );
      if (activityRef) {
        podcastTaskActivity.downloadProgress({
          ...activityRef,
          progress: activeDownload?.progress ?? 0,
          stage: "downloading",
        });
      }
      return;
    }

    await this.retryDownload(episodeId);
  }

  async cancelDownload(episodeId: number, capturedScopeId?: string) {
    const scopeId = capturedScopeId ?? (await this.getDownloadScope()).scopeId;
    const downloadKey = buildDownloadKey(scopeId, episodeId);

    const pendingCleanup = this.downloadCleanupPromises[downloadKey];
    if (pendingCleanup) {
      delete this.downloadAttemptTokens[downloadKey];
      delete this.downloadResumables[downloadKey];
      useDownloadStore.getState().removeActiveDownload(episodeId, scopeId);
      const activityRef = this.downloadActivityRefs[downloadKey];
      if (activityRef) {
        podcastTaskActivity.downloadCancelled(activityRef);
        delete this.downloadActivityRefs[downloadKey];
      }
      await pendingCleanup;
      return;
    }

    // Cancel the in-flight download if it exists
    delete this.downloadAttemptTokens[downloadKey];

    const resumable = this.downloadResumables[downloadKey];
    if (resumable) {
      delete this.downloadResumables[downloadKey];
    }

    // Remove from active downloads before awaiting native pause so cancellation is terminal.
    useDownloadStore.getState().removeActiveDownload(episodeId, scopeId);
    const activityRef = this.downloadActivityRefs[downloadKey];
    if (activityRef) {
      podcastTaskActivity.downloadCancelled(activityRef);
      delete this.downloadActivityRefs[downloadKey];
    }

    const localPath = `${PODCAST_DIR}${hashScopeId(scopeId)}/${episodeId}.mp3`;
    const cleanup = (async () => {
      if (resumable) {
        try {
          await resumable.pauseAsync();
        } catch {
          // Ignore errors if already stopped
        }
      }

      // Try to delete partially downloaded file before another same-key attempt starts.
      try {
        await deleteAsync(localPath, { idempotent: true });
      } catch {
        // File might not exist
      }
    })();

    this.downloadCleanupPromises[downloadKey] = cleanup;
    try {
      await cleanup;
    } finally {
      if (this.downloadCleanupPromises[downloadKey] === cleanup) {
        delete this.downloadCleanupPromises[downloadKey];
      }
    }
  }

  async purgeScope(scopeId: string) {
    const store = useDownloadStore.getState();
    const active = Object.values(store.activeDownloads).filter(
      (item) => item.scopeId === scopeId,
    );
    for (const item of active)
      await this.cancelDownload(item.episodeId, scopeId);
    const records = Object.values(useDownloadStore.getState().downloads);
    for (const item of records.filter((record) => record.scopeId === scopeId)) {
      // Old scope hashes were only 32 bits. Never erase a colliding owner's file.
      if (
        !records.some(
          (other) =>
            other.scopeId !== scopeId && other.localPath === item.localPath,
        )
      )
        await deleteAsync(item.localPath, { idempotent: true });
      useDownloadStore.getState().removeDownload(item.episode.id, scopeId);
    }
  }

  async deleteDownload(episodeId: number) {
    const store = useDownloadStore.getState();
    const scope = await this.getDownloadScope();
    const download = getScopedPodcastDownload(
      store.downloads,
      episodeId,
      scope.scopeId,
    );

    if (download) {
      try {
        await deleteAsync(download.localPath, { idempotent: true });
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.download.delete",
        });
        showNativeNotice({
          title: describeMessage("podcast:player.download.notRemovedTitle"),
          message: describeMessage("podcast:player.download.notRemovedMessage"),
          tone: "warning",
          dedupeKey: `podcast-download-delete-failed:${episodeId}`,
        });
        return;
      }
      store.removeDownload(episodeId, scope.scopeId);
      podcastActivity.downloadRemoved({
        sourceId: MOBILE_DOWNLOAD_ACTIVITY_SOURCE_ID,
        resource: {
          type: "podcast_episode",
          id: String(episodeId),
          title: download.episode.title,
        },
      });
    }
  }
}

export const downloadService = new DownloadService();
