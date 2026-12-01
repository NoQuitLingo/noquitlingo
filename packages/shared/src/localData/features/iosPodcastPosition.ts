import {
  ApiError,
  authFetch,
  authService,
  podcastApi,
  type PodcastEpisode,
} from "@lumoralingo/api";
import { navigationContinueResource } from "../../clientCache/resources/navigation";
import { podcastRecentResource } from "../../clientCache/resources/podcastRecent";
import { newReadingProgressWriteId } from "../../utils/readingProgressOutbox";
import { LocalDataError } from "../contracts";
import { projectedRecord, readRecord } from "../records";
import { getLocalDataRuntime, type LocalDataRuntime } from "../runtime";
import { snapshotLocalResource } from "../snapshot";

const command = "podcast.ios-position";
const rowId = (episodeId: number) => `podcast:position:${episodeId}`;
type PositionReason = "playing" | "pause" | "seek" | "finish";
type Position = {
  position_seconds: number;
  timestamp: number;
  device_id: string;
  device_type: "ios";
  duration?: number;
  playback_rate: number;
  is_finished: boolean;
};

/** The v3 activity journal measures listening time, not the playback cursor. */
export function registerIosPodcastPositionReplay(runtime: LocalDataRuntime) {
  // These Mobile resources use locale-neutral snapshot identities.
  const previews = [
    snapshotLocalResource(
      "navigation",
      navigationContinueResource(authFetch, { locale: "en-US" }),
    ),
    snapshotLocalResource("podcast", podcastRecentResource(authFetch, "en-US")),
  ];
  runtime.registerCommand({
    id: command,
    async execute(operation, context) {
      const { episodeId, position, reason } = operation.payload as unknown as {
        episodeId: number;
        position: Position;
        reason?: PositionReason;
      };
      const periodic = reason === "playing" && !position.is_finished;
      // A later pause/seek supersedes an unsent tick, but not an explicit finish.
      const row = await readRecord(
        context,
        "resource-snapshots",
        rowId(episodeId),
      );
      if (!position.is_finished && row?.pendingOperation !== operation.id)
        return { status: "acknowledged" };
      try {
        await podcastApi.syncObservedPosition(episodeId, position, {
          signal: context.signal,
          ...(periodic ? { mutationNotification: "none" } : {}),
        });
        // Continue and Recently Played should catch up on the next read,
        // not wake hidden shelves, statistics, or preparation on each tick.
        if (periodic && !context.signal.aborted)
          previews.forEach((preview) =>
            runtime.expireResourceOnNextRead(preview),
          );
        // The endpoint also acknowledges a stale timestamp while keeping the
        // newer server position. Never restamp a retry or replay a high-water mark.
        return { status: "acknowledged" };
      } catch (error) {
        if (error instanceof ApiError && [403, 404, 410].includes(error.status))
          return { status: "restricted" };
        throw error;
      }
    },
  });
}

/** Capture the local admission when this native player is created, not on a late callback. */
export function captureIosPodcastPositionWriter(
  episodeId: number,
  getDeviceId: () => Promise<string>,
) {
  const runtime = getLocalDataRuntime();
  const admission = runtime?.getAdmission();
  if (!runtime || !admission) return;
  const current = authService.captureLocalAdmissionGuard();
  let lastAt = Date.now();
  let writes = Promise.resolve();
  return (
    seconds: number,
    duration: number,
    rate: number,
    reason: PositionReason,
  ) => {
    if (!Number.isFinite(seconds) || seconds < 0 || !current()) return;
    const timestamp = Date.now();
    if (reason === "playing" && timestamp - lastAt < 5000) return;
    lastAt = timestamp;
    // Only serialize local commits; a slow or unavailable network never holds a seek.
    const work = writes.then(async () => {
      const context = await runtime.context();
      const deviceId = await getDeviceId();
      if (!current() || runtime.getAdmission()?.epoch !== admission.epoch)
        return;
      const position: Position = {
        position_seconds: seconds,
        timestamp,
        ...(Number.isFinite(duration) && duration > 0
          ? { duration: Math.round(duration) }
          : {}),
        playback_rate: rate,
        device_id: deviceId,
        device_type: "ios",
        is_finished: reason === "finish",
      };
      const row = projectedRecord(
        "resource-snapshots",
        rowId(episodeId),
        position,
      );
      await context.commit({
        origin: "local",
        upserts: [row],
        operation: {
          id: `podcast:position:${newReadingProgressWriteId()}`,
          command,
          collection: row.collection,
          entityId: row.id,
          payload: { episodeId, position, reason },
          basis: null,
        },
      });
      void runtime.flush().catch(() => undefined);
    });
    writes = work.catch(() => undefined);
    return work;
  };
}

/** Use the last device observation only for a verified download without fresh
 * metadata. Acknowledgement clears replay intent, not the retained cursor. */
export async function readIosPodcastDownloadResumeEpisode(
  episode: PodcastEpisode,
  scope: string,
): Promise<PodcastEpisode | null> {
  const runtime = getLocalDataRuntime();
  const admission = runtime?.getAdmission();
  if (!runtime || admission?.scope !== scope) return null;
  const current = authService.captureLocalAdmissionGuard();
  const context = await runtime.context();
  if (
    !current() ||
    context.scope !== scope ||
    runtime.getAdmission()?.epoch !== admission.epoch
  )
    return null;
  const row = await readRecord(
    context,
    "resource-snapshots",
    rowId(episode.id),
  );
  if (!current() || context.signal.aborted) return null;

  const position = row?.value as unknown as Position | undefined;
  if (
    !position ||
    position.device_type !== "ios" ||
    !Number.isFinite(position.timestamp) ||
    !Number.isFinite(position.position_seconds) ||
    position.position_seconds < 0
  )
    return null;

  const duration =
    position.duration &&
    Number.isFinite(position.duration) &&
    position.duration > 0
      ? position.duration
      : episode.duration_seconds;
  return {
    ...episode,
    duration_seconds: duration,
    position_seconds:
      duration && duration > 0
        ? Math.min(position.position_seconds, duration)
        : position.position_seconds,
    is_finished: Boolean(episode.is_finished || position.is_finished),
  };
}

/** Fresh episode metadata is still required. Only an unacknowledged, newer
 * observation may override the server cursor; old scalar device saves cannot. */
export async function getIosPodcastResumeEpisode(episodeId: number) {
  const runtime = getLocalDataRuntime();
  const admission = runtime?.getAdmission();
  if (!runtime || !admission) return podcastApi.getEpisode(episodeId);
  const current = authService.captureRuntimeGuard();
  const check = () => {
    if (!current() || runtime.getAdmission()?.epoch !== admission.epoch)
      throw new LocalDataError("retired");
  };
  const pending = await readRecord(
    await runtime.context(),
    "resource-snapshots",
    rowId(episodeId),
  );
  check();
  if (!pending?.pendingOperation) return podcastApi.getEpisode(episodeId);
  const [episode, state] = await Promise.all([
    podcastApi.getEpisode(episodeId),
    podcastApi.getPositionPreflight(episodeId),
  ]);
  check();
  const position = pending.value as unknown as Position;
  const localWins =
    !state.exists ||
    position.timestamp > Date.parse(state.last_synced_at ?? "");
  return {
    ...episode,
    position_seconds: localWins
      ? position.position_seconds
      : state.position_seconds,
    is_finished: state.is_finished || (localWins && position.is_finished),
  };
}
