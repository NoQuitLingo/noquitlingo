/**
 * Local Progress Storage using IndexedDB.
 * Handles high-frequency position saves and device identification.
 */

import { authService, runWithRequestDeadline } from "@noquitlingo/api";
import {
  createPodcastPositionStorage,
  type PodcastLocalPosition,
} from "./podcastPositionStorage";
import * as podcastApi from "../api/podcast";
import { reportWebActionFailure } from "./actionFailureReporting";

const positionStorage = createPodcastPositionStorage();

type DeviceType = "mobile" | "tablet" | "desktop";

type LocalPositionRecord = PodcastLocalPosition;

interface ServerPosition {
  position_seconds?: number;
  progress_percent?: number | null;
  is_finished?: boolean;
  exists?: boolean;
  last_synced_at?: string | null;
}

interface LatestPositionResult {
  position: number;
  isFinished: boolean;
  timestamp?: number;
}

type LocalProgressOptions = {
  desktopLocal?: boolean;
  durationSeconds?: number | null;
  signal?: AbortSignal;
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

function hasIndexedDB(): boolean {
  return typeof indexedDB !== "undefined";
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

async function syncPendingPosition(
  scope: string,
  observation: LocalPositionRecord,
  isCurrent: () => boolean,
) {
  try {
    if (!isCurrent()) return;
    const result = await podcastApi.syncPosition(observation.episodeId, {
      ...observation,
      duration: observation.durationSeconds,
    });
    if (!result?.success || !isCurrent()) return;
    await positionStorage.settlePending(
      scope,
      observation,
      result.conflict_resolved
        ? {
            position: result.position_seconds,
            isFinished: result.is_finished,
            timestamp: result.server_timestamp,
          }
        : undefined,
    );
  } catch (error) {
    // Keep the original observation for the next connected resume.
    reportWebActionFailure(error, {
      operation: "podcast.progress.pending_sync",
      severity: "warning",
    });
  }
}

export async function savePositionLocal(
  episodeId: number,
  position: number,
  playbackRate = 1.0,
  isFinished = false,
  options: LocalProgressOptions & {
    periodic?: boolean;
    syncOnSave?: boolean;
  } = {},
) {
  const scope = authService.getSessionScope();
  const isCurrent = authService.captureRuntimeGuard();
  if (!scope) return undefined;
  const observation: LocalPositionRecord = {
    episodeId,
    position,
    isFinished,
    timestamp: Date.now(),
    deviceId: getDeviceId(),
    deviceType: getDeviceType(),
    playbackRate,
    ...(!options.desktopLocal && options.syncOnSave
      ? {
          pendingSync: true,
          durationSeconds: options.durationSeconds ?? undefined,
        }
      : {}),
  };
  let saved: LocalPositionRecord | undefined;
  try {
    if (!options.desktopLocal && hasIndexedDB()) {
      saved = await runWithRequestDeadline(
        (signal) => positionStorage.save(scope, observation, signal),
        2_000,
      );
    }
  } catch (error) {
    reportWebActionFailure(error, {
      operation: "podcast.progress.indexed_db_save",
      severity: "warning",
    });
  }

  const progressRecord = saved ?? observation;
  if (progressRecord.pendingSync) {
    void syncPendingPosition(scope, progressRecord, isCurrent);
  }

  let desktopSaved = false;
  if (options.desktopLocal && isCurrent()) {
    try {
      await podcastApi.syncPosition(
        episodeId,
        {
          position: progressRecord.position,
          duration: options.durationSeconds ?? undefined,
          timestamp: progressRecord.timestamp,
          playbackRate: progressRecord.playbackRate,
          isFinished: progressRecord.isFinished,
          deviceId: progressRecord.deviceId,
          deviceType: progressRecord.deviceType,
        },
        options.periodic
          ? { periodic: true }
          : isFinished
            ? { completion: true }
            : undefined,
      );
      desktopSaved = true;
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "podcast.progress.desktop_local_save",
        severity: "warning",
      });
    }
  }

  return isCurrent()
    ? (saved ?? (desktopSaved ? progressRecord : undefined))
    : undefined;
}

export async function getLocalPosition(
  episodeId: number,
  options: LocalProgressOptions = {},
) {
  const scope = authService.getSessionScope();
  const isCurrent = authService.captureRuntimeGuard();
  if (!scope || options.desktopLocal || !hasIndexedDB()) return null;
  try {
    const position = await runWithRequestDeadline(
      (signal) => positionStorage.get(scope, episodeId, signal),
      2_000,
      options.signal,
    );
    return isCurrent() ? position : null;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    reportWebActionFailure(error, {
      operation: "podcast.progress.local_read",
      severity: "warning",
    });
    return null;
  }
}

export async function getLatestPosition(
  episodeId: number,
  options: LocalProgressOptions & { serverDeadlineMs?: number } = {},
): Promise<LatestPositionResult> {
  const scope = authService.getSessionScope();
  const isCurrent = authService.captureRuntimeGuard();
  if (!scope) return { position: 0, isFinished: false };
  try {
    options.signal?.throwIfAborted();
    const local = await getLocalPosition(episodeId, options);

    options.signal?.throwIfAborted();
    if (!isCurrent()) return { position: 0, isFinished: false };
    let server: ServerPosition | null = null;
    try {
      server = (await runWithRequestDeadline(
        (signal) => podcastApi.getEpisodePosition(episodeId, { signal }),
        options.serverDeadlineMs ?? 15_000,
        options.signal,
      )) as ServerPosition;
    } catch (error) {
      if (options.signal?.aborted) throw error;
      reportWebActionFailure(error, {
        operation: "podcast.progress.server_read",
        severity: "warning",
      });
    }

    if (!isCurrent()) return { position: 0, isFinished: false };
    if (local?.pendingSync && server) {
      const serverTime = Date.parse(server.last_synced_at ?? "");
      if (server.exists === false || local.timestamp > serverTime) {
        void syncPendingPosition(scope, local, isCurrent);
        return {
          position: local.position,
          isFinished: Boolean(local.isFinished || server.is_finished),
        };
      }
      if (Number.isFinite(serverTime)) {
        void positionStorage
          .settlePending(scope, local, {
            position: server.position_seconds ?? 0,
            isFinished: Boolean(server.is_finished),
            timestamp: serverTime,
          })
          .catch((error) => {
            reportWebActionFailure(error, {
              operation: "podcast.progress.pending_acknowledge",
              severity: "warning",
            });
          });
      }
    }
    return resolveLatestPositionFromSources({ local, server });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    reportWebActionFailure(error, {
      operation: "podcast.progress.latest_resolve",
      severity: "warning",
    });
    return { position: 0, isFinished: false };
  }
}
