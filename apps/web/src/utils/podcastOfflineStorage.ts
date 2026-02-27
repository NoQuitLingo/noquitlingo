import * as podcastApi from "../api/podcast";
import {
  clearPodcastCache,
  downloadEpisodeForOffline,
  getOfflineEpisodeIds,
  removeOfflineEpisode,
} from "./offline";
import {
  saveBlobToDesktopPath,
  statDesktopPath,
  type SaveFileToPathResult,
} from "./desktopBridge";
import {
  clearDesktopExportedAudioPaths,
  listDesktopExportedAudioEpisodeIdsAsync,
  pruneInvalidDesktopExportedAudioRecords,
  removeDesktopExportedAudioPath,
  setDesktopExportedAudioPath,
} from "./desktopAudioLibrary";

type ProgressCallback = (received: number, total: number) => void;

export type PodcastOfflineEpisodeInput = {
  id: number;
  title: string;
  audio_url: string;
  file_size?: number;
};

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

export async function loadOfflineEpisodeIds(
  desktopRuntime: boolean,
): Promise<number[]> {
  if (desktopRuntime) {
    await pruneInvalidDesktopExportedAudioRecords();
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
  if (!desktopRuntime) {
    await downloadEpisodeForOffline(
      episode.id,
      episode.audio_url,
      onProgress,
      signal || null,
      episode.file_size || null,
    );
    return;
  }

  if (!desktopDirectoryPath) {
    throw new Error("Desktop download directory is not configured.");
  }

  const blob = await podcastApi.downloadEpisode(episode.id);
  onProgress?.(1, 100);

  const fileName = `${sanitizeFileName(episode.title) || `episode-${episode.id}`}.${inferAudioExtension(episode.audio_url)}`;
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
  });
  onProgress?.(100, 100);
}

export async function removeOfflineEpisodeForRuntime(
  desktopRuntime: boolean,
  episodeId: number,
  audioUrl: string,
): Promise<boolean> {
  if (!desktopRuntime) {
    return removeOfflineEpisode(episodeId, audioUrl);
  }

  await removeDesktopExportedAudioPath(episodeId);
  return true;
}

export async function clearOfflineForRuntime(
  desktopRuntime: boolean,
): Promise<boolean> {
  if (!desktopRuntime) {
    return clearPodcastCache();
  }

  await clearDesktopExportedAudioPaths();
  return true;
}
