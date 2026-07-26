import { apiGet, apiPost, apiPut } from "./auth";
import {
  tryGetDesktopLocalAudiobookBundle,
  tryGetDesktopLocalAudiobookCatalog,
} from "./audiobookLocalContent";

/**
 * Transcribe an audiobook track.
 * @param {string} bookId - The ID of the audiobook.
 * @param {number} trackIndex - The index of the track to transcribe.
 * @param {boolean} force - Whether to force re-transcription if subtitles exist.
 */
export const transcribeAudiobook = async (
  bookId: string,
  trackIndex = 0,
  force = false,
  transcriptionRemoteUrl?: string,
) => {
  const remoteUrl = transcriptionRemoteUrl?.trim();
  return apiPost(
    `/api/content/audiobook/${encodeURIComponent(bookId)}/transcribe?track=${trackIndex}`,
    remoteUrl ? { force, remote_url: remoteUrl } : { force },
  );
};

/**
 * Get audiobook details.
 * @param {string} bookId - The ID of the audiobook.
 * @param {number} track - The track index.
 */
export const getAudiobook = async (bookId: string, track = 0) => {
  const path = `/api/content/audiobook/${encodeURIComponent(bookId)}?track=${track}`;
  const localBundle = await tryGetDesktopLocalAudiobookBundle(path);
  return localBundle ?? apiGet(path);
};

/**
 * List all audiobooks.
 */
export const listAudiobooks = async () => {
  const path = "/api/content/audiobook/";
  const localCatalog = await tryGetDesktopLocalAudiobookCatalog(path);
  return localCatalog ?? apiGet(path);
};

export interface AudiobookProgressPayload {
  track_index?: number;
  position_seconds?: number;
  duration_seconds?: number;
  is_finished?: boolean;
  last_mode?: "casual" | "timeline";
}

export const getAudiobookProgress = async (bookId: string) => {
  return apiGet(
    `/api/content/audiobook/${encodeURIComponent(bookId)}/progress`,
  );
};

export const saveAudiobookProgress = async (
  bookId: string,
  payload: AudiobookProgressPayload,
) => {
  return apiPut(
    `/api/content/audiobook/${encodeURIComponent(bookId)}/progress`,
    payload,
  );
};
