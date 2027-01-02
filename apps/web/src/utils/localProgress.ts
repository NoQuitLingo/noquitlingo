/**
 * Local Progress Storage using IndexedDB.
 * Handles high-frequency position saves and device identification.
 */

import { authService, runWithRequestDeadline } from "@noquitlingo/api";
import {
  withPodcastPosition,
  observedPodcastPosition,
  type PodcastPosition,
} from "@noquitlingo/shared/local-data";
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
  refresh?: Promise<LatestPositionResult | null>;
}

type LocalProgressOptions = {
  desktopLocal?: boolean;
  durationSeconds?: number | null;
  signal?: AbortSignal;
};

export function resolveLatestPositionFromSources({
  local,
  server,
  episode,
}: {
  local: LocalPositionRecord | null;
  server: ServerPosition | null;
  episode?: PodcastPosition;
}): LatestPositionResult {
  // Only a timestamped episode projection is progress. In particular, neither
  // an arbitrary row nor the time a response arrived is an observation.
  const saved = observedPodcastPosition(episode) ?? {};
  const remote =
    server && server.exists !== false
      ? {
          position_seconds: server.position_seconds,
          is_finished: server.is_finished,
          position_updated_at_ms: Date.parse(server.last_synced_at ?? ""),
        }
      : undefined;
  const device = local && {
    position_seconds: local.position ?? local.current_position,
    position_updated_at_ms: local.timestamp,
    is_finished: local.isFinished,
  };
  const selected = withPodcastPosition(
    withPodcastPosition(saved, remote),
    device,
  );
  return {
    position: selected.position_seconds ?? 0,
    isFinished: Boolean(selected.is_finished),
  };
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
  options: LocalProgressOptions & { playback?: PodcastPosition } = {},
): Promise<LatestPositionResult> {
  const scope = authService.getSessionScope();
  const isCurrent = authService.captureRuntimeGuard();
  if (!scope) return { position: 0, isFinished: false };
  try {
    options.signal?.throwIfAborted();
    const local = await getLocalPosition(episodeId, options);

    options.signal?.throwIfAborted();
    if (!isCurrent()) return { position: 0, isFinished: false };
    const refresh = async (): Promise<LatestPositionResult | null> => {
      let server: ServerPosition;
      try {
        server = (await runWithRequestDeadline(
          (signal) => podcastApi.getEpisodePosition(episodeId, { signal }),
          15_000,
          options.signal,
        )) as ServerPosition;
      } catch (error) {
        if (!options.signal?.aborted)
          reportWebActionFailure(error, {
            operation: "podcast.progress.server_read",
            severity: "warning",
          });
        return null;
      }
      if (!server || !isCurrent() || options.signal?.aborted) return null;
      if (local?.pendingSync) {
        const serverTime = Date.parse(server.last_synced_at ?? "");
        if (
          server.exists === false ||
          !Number.isFinite(serverTime) ||
          local.timestamp > serverTime
        ) {
          void syncPendingPosition(scope, local, isCurrent);
        } else {
          void positionStorage
            .settlePending(scope, local, {
              position: server.position_seconds ?? 0,
              isFinished: Boolean(server.is_finished),
              timestamp: serverTime,
            })
            .catch((error) =>
              reportWebActionFailure(error, {
                operation: "podcast.progress.pending_acknowledge",
                severity: "warning",
              }),
            );
        }
      }
      return resolveLatestPositionFromSources({
        local,
        server,
        episode: options.playback,
      });
    };
    const initial = resolveLatestPositionFromSources({
      local,
      server: null,
      episode: options.playback,
    });
    // The desktop Local-Only position endpoint is the local storage adapter.
    // Other players may use a refresh that wins the race with media loading,
    // but never wait for the gateway or apply it to a running clock.
    if (options.playback && !options.desktopLocal)
      return { ...initial, refresh: refresh() };
    const latest = await refresh();
    options.signal?.throwIfAborted();
    if (!isCurrent()) return { position: 0, isFinished: false };
    return latest ?? initial;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    reportWebActionFailure(error, {
      operation: "podcast.progress.latest_resolve",
      severity: "warning",
    });
    return { position: 0, isFinished: false };
  }
}
