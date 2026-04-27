/**
 * Local Progress Storage using IndexedDB.
 * Handles high-frequency position saves and device identification.
 */

import * as podcastApi from "../api/podcast";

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
      console.error("IndexedDB error:", request.error);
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
) {
  try {
    const db = await openDB();
    return await new Promise<LocalPositionRecord>((resolve, reject) => {
      const transaction = db.transaction(STORES.POSITIONS, "readwrite");
      const store = transaction.objectStore(STORES.POSITIONS);
      const existingRequest = store.get(episodeId);

      existingRequest.onsuccess = () => {
        const existing = existingRequest.result as LocalPositionRecord | undefined;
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
  } catch (error) {
    console.error("Failed to save local position:", error);
    return undefined;
  }
}

export async function getLocalPosition(episodeId: number) {
  try {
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
    console.error("Failed to get local position:", error);
    return null;
  }
}

export async function getLatestPosition(
  episodeId: number,
): Promise<LatestPositionResult> {
  try {
    const local = await getLocalPosition(episodeId);

    let server: ServerPosition | null = null;
    try {
      server = (await podcastApi.getEpisodePosition(
        episodeId,
      )) as ServerPosition;
    } catch (error) {
      console.warn("Failed to fetch server position:", error);
    }

    return resolveLatestPositionFromSources({ local, server });
  } catch (error) {
    console.error("getLatestPosition error:", error);
    return { position: 0, isFinished: false };
  }
}
