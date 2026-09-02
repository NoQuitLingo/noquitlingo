/**
 * Local Progress Storage using IndexedDB.
 * Handles high-frequency position saves and device identification.
 */

import * as podcastApi from "../api/podcast";
import { reportWebActionFailure } from "./actionFailureReporting";

const DB_NAME = "podcast_progress_db";
const DB_VERSION = 1;

const STORES = {
  POSITIONS: "positions",
} as const;

type DeviceType = "mobile" | "tablet" | "desktop";

interface LocalPositionRecord {
  episodeId: number;
  position: number;
  current_position?: number;
  isFinished: boolean;
  timestamp: number;
  deviceId: string;
  deviceType: DeviceType;
  playbackRate: number;
}

interface ServerPosition {
  position_seconds?: number;
  progress_percent?: number | null;
  is_finished?: boolean;
}

interface LatestPositionResult {
  position: number;
  isFinished: boolean;
  timestamp?: number;
}

type LocalProgressOptions = {
  desktopLocal?: boolean;
  durationSeconds?: number | null;
};

export function resolveLatestPositionFromSources({
  local,
  server,
}: {
  local: LocalPositionRecord | null;
  server: ServerPosition | null;
}): LatestPositionResult {
  if (server) {
    return {
      position: server.position_seconds ?? 0,
      isFinished: Boolean(server.is_finished),
    };
  }
  if (local) {
    return {
      position: local.position ?? local.current_position ?? 0,
      isFinished: local.isFinished,
    };
  }
  return { position: 0, isFinished: false };
}

let dbPromise: Promise<IDBDatabase> | null = null;

function hasIndexedDB(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.POSITIONS)) {
        db.createObjectStore(STORES.POSITIONS, { keyPath: "episodeId" });
      }
    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = () => {
      reject(request.error);
    };
  });

  return dbPromise;
}

export function getDeviceId() {
  let deviceId = localStorage.getItem("device_id");
  if (!deviceId) {
    deviceId = crypto.randomUUID
      ? crypto.randomUUID()
      : `device-${Math.random().toString(36).slice(2, 11)}${Date.now()}`;
    localStorage.setItem("device_id", deviceId);
  }
  return deviceId;
}

export function getDeviceType(): DeviceType {
  const ua = navigator.userAgent;
  if (/(tablet|ipad|playbook|silk)|(android(?!.*mobi))/i.test(ua)) {
    return "tablet";
  }
  if (
    /Mobile|Android|iP(hone|od)|IEMobile|BlackBerry|Kindle|Silk-Accelerated|(hpw|web)OS|Opera M(obi|ini)/.test(
      ua,
    )
  ) {
    return "mobile";
  }
  return "desktop";
}

export async function savePositionLocal(
  episodeId: number,
  position: number,
  playbackRate = 1.0,
  isFinished = false,
  options: LocalProgressOptions = {},
) {
  let saved: LocalPositionRecord | undefined;
  try {
    if (!options.desktopLocal && hasIndexedDB()) {
      const db = await openDB();
      saved = await new Promise<LocalPositionRecord>((resolve, reject) => {
        const transaction = db.transaction(STORES.POSITIONS, "readwrite");
        const store = transaction.objectStore(STORES.POSITIONS);
        const existingRequest = store.get(episodeId);

        existingRequest.onsuccess = () => {
          const existing = existingRequest.result as
            LocalPositionRecord | undefined;
          const data: LocalPositionRecord = {
            episodeId,
            position,
            isFinished: Boolean(isFinished || existing?.isFinished),
            timestamp: Date.now(),
            deviceId: getDeviceId(),
            deviceType: getDeviceType(),
            playbackRate,
          };

          const request = store.put(data);
          request.onsuccess = () => resolve(data);
          request.onerror = () => reject(request.error);
        };
        existingRequest.onerror = () => reject(existingRequest.error);
      });
    }
  } catch (error) {
    reportWebActionFailure(error, {
      operation: "podcast.progress.indexed_db_save",
      severity: "warning",
    });
  }

  const progressRecord =
    saved ??
    ({
      episodeId,
      position,
      isFinished,
      timestamp: Date.now(),
      deviceId: getDeviceId(),
      deviceType: getDeviceType(),
      playbackRate,
    } satisfies LocalPositionRecord);

  let desktopSaved = false;
  if (options.desktopLocal) {
    try {
      await podcastApi.syncPosition(episodeId, {
        position: progressRecord.position,
        duration: options.durationSeconds ?? undefined,
        timestamp: progressRecord.timestamp,
        playbackRate: progressRecord.playbackRate,
        isFinished: progressRecord.isFinished,
        deviceId: progressRecord.deviceId,
        deviceType: progressRecord.deviceType,
      });
      desktopSaved = true;
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "podcast.progress.desktop_local_save",
        severity: "warning",
      });
    }
  }

  return saved ?? (desktopSaved ? progressRecord : undefined);
}

export async function getLocalPosition(
  episodeId: number,
  options: LocalProgressOptions = {},
) {
  try {
    if (options.desktopLocal) {
      return null;
    }
    if (!hasIndexedDB()) {
      return null;
    }

    const db = await openDB();
    return await new Promise<LocalPositionRecord | null>((resolve, reject) => {
      const transaction = db.transaction(STORES.POSITIONS, "readonly");
      const store = transaction.objectStore(STORES.POSITIONS);
      const request = store.get(episodeId);

      request.onsuccess = () =>
        resolve((request.result as LocalPositionRecord) || null);
      request.onerror = () => reject(request.error);
    });
  } catch (error) {
    reportWebActionFailure(error, {
      operation: "podcast.progress.local_read",
      severity: "warning",
    });
    return null;
  }
}

export async function getLatestPosition(
  episodeId: number,
  options: LocalProgressOptions = {},
): Promise<LatestPositionResult> {
  try {
    const local = await getLocalPosition(episodeId, options);

    let server: ServerPosition | null = null;
    try {
      server = (await podcastApi.getEpisodePosition(
        episodeId,
      )) as ServerPosition;
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "podcast.progress.server_read",
        severity: "warning",
      });
    }

    return resolveLatestPositionFromSources({ local, server });
  } catch (error) {
    reportWebActionFailure(error, {
      operation: "podcast.progress.latest_resolve",
      severity: "warning",
    });
    return { position: 0, isFinished: false };
  }
}
