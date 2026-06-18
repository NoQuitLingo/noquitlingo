import {
  getInfoAsync,
  makeDirectoryAsync,
  deleteAsync,
  createDownloadResumable,
  documentDirectory,
  type DownloadResumable,
  type DownloadProgressData,
} from "expo-file-system/legacy";
import { useDownloadStore, useSettingsStore } from "@lumoralingo/store";
import type { PodcastEpisode } from "@lumoralingo/api";
import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import {
  getScopedPodcastActiveDownload,
  getScopedPodcastDownload,
} from "../features/podcast/downloadScope";
import { buildPodcastBackendProxyPlaybackUri } from "../utils/podcastProxyUrl";

const PODCAST_DIR = documentDirectory + "podcasts/";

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

class DownloadService {
  private downloadResumables: Record<string, DownloadResumable> = {};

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
        console.log(
          `[DownloadService] Marking orphaned download as paused: ${item.episode?.title || item.episodeId}`,
        );
        store.updateActiveDownload(
          item.episodeId,
          {
            status: "paused",
            error: "Interrupted by app restart",
            scopeId: item.scopeId,
          },
          item.scopeId,
        );
      }
    }

    if (activeDownloads.length > 0) {
      console.log(
        `[DownloadService] Found ${activeDownloads.length} active downloads from previous session`,
      );
    }
  }

  /**
   * Retry a paused/failed download
   */
  async retryDownload(episodeId: number) {
    const store = useDownloadStore.getState();
    const scope = await this.getDownloadScope();
    const activeDownload = getScopedPodcastActiveDownload(
      store.activeDownloads,
      episodeId,
      scope.scopeId,
    );

    if (!activeDownload?.episode) {
      console.error("Cannot retry: no episode data for", episodeId);
      return;
    }

    // Remove old active download and start fresh
    store.removeActiveDownload(episodeId, scope.scopeId);
    await this.downloadEpisode(activeDownload.episode);
  }

  async downloadEpisode(episode: PodcastEpisode) {
    const scope = await this.getDownloadScope();
    const scopeId = scope.scopeId;
    const store = useDownloadStore.getState();

    if (
      getScopedPodcastDownload(store.downloads, episode.id, scopeId) ||
      getScopedPodcastActiveDownload(store.activeDownloads, episode.id, scopeId)
    ) {
      return;
    }

    const downloadKey = buildDownloadKey(scopeId, episode.id);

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

    try {
      const podcastDir = await this.ensurePodcastDirectory(scopeId);
      if (
        !getScopedPodcastActiveDownload(
          useDownloadStore.getState().activeDownloads,
          episode.id,
          scopeId,
        )
      ) {
        return;
      }

      const localPath = podcastDir + `${episode.id}.mp3`;
      const callback = (downloadProgress: DownloadProgressData) => {
        const expected = downloadProgress.totalBytesExpectedToWrite;
        if (!expected || expected <= 0) {
          return;
        }

        const progress = downloadProgress.totalBytesWritten / expected;
        store.updateActiveDownload(episode.id, { progress, scopeId }, scopeId);
      };

      const downloadUri = useSettingsStore.getState().podcastProxyPlaybackEnabled
        ? await buildPodcastBackendProxyPlaybackUri(episode.id)
        : episode.audio_url;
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
        // `downloadAsync` does not throw on HTTP errors — a 401 from the
        // podcast proxy (expired access token, etc.) silently writes the
        // ~144-byte JSON error body to disk as if it were the mp3. Reject
        // anything that is not a clean 200 so the user never ends up with
        // a poisoned file in their offline downloads.
        if (result.status !== 200) {
          await deleteAsync(result.uri, { idempotent: true }).catch(() => {});
          throw new Error(`Download failed (HTTP ${result.status})`);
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

        store.addDownload(episode, result.uri, size, scopeId);
        store.removeActiveDownload(episode.id, scopeId);
      }
    } catch (e) {
      console.error("Download failed", e);
      if (
        getScopedPodcastActiveDownload(
          useDownloadStore.getState().activeDownloads,
          episode.id,
          scopeId,
        )
      ) {
        store.updateActiveDownload(
          episode.id,
          {
            status: "error",
            error: "Download failed",
            scopeId,
          },
          scopeId,
        );
      }
    } finally {
      delete this.downloadResumables[downloadKey];
    }
  }

  async pauseDownload(episodeId: number) {
    const scope = await this.getDownloadScope();
    const resumable = this.downloadResumables[
      buildDownloadKey(scope.scopeId, episodeId)
    ];
    if (resumable) {
      await resumable.pauseAsync();
      useDownloadStore
        .getState()
        .updateActiveDownload(
          episodeId,
          { status: "paused", scopeId: scope.scopeId },
          scope.scopeId,
        );
    }
  }

  async resumeDownload(episodeId: number) {
    const scope = await this.getDownloadScope();
    const resumable = this.downloadResumables[
      buildDownloadKey(scope.scopeId, episodeId)
    ];
    if (resumable) {
      await resumable.resumeAsync();
      useDownloadStore
        .getState()
        .updateActiveDownload(
          episodeId,
          { status: "downloading", scopeId: scope.scopeId },
          scope.scopeId,
        );
      return;
    }

    await this.retryDownload(episodeId);
  }

  async cancelDownload(episodeId: number) {
    const scope = await this.getDownloadScope();
    const scopeId = scope.scopeId;
    const downloadKey = buildDownloadKey(scopeId, episodeId);

    // Cancel the in-flight download if it exists
    const resumable = this.downloadResumables[downloadKey];
    if (resumable) {
      try {
        await resumable.pauseAsync();
      } catch {
        // Ignore errors if already stopped
      }
      delete this.downloadResumables[downloadKey];
    }

    // Remove from active downloads
    useDownloadStore.getState().removeActiveDownload(episodeId, scopeId);

    // Try to delete partially downloaded file
    const localPath = `${PODCAST_DIR}${hashScopeId(scopeId)}/${episodeId}.mp3`;
    try {
      await deleteAsync(localPath, { idempotent: true });
    } catch {
      // File might not exist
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
      } catch (e) {
        console.warn("File delete failed (might be already gone)", e);
      }
      store.removeDownload(episodeId, scope.scopeId);
    }
  }
}

export const downloadService = new DownloadService();
