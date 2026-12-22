import {
  apiPost,
  ApiError,
  authService,
  toSessionPlaybackPayload,
  bindLocalPodcastSessions,
  type ListeningSnapshotIngestV2Request,
  type ListeningMode,
  type PodcastSessionIdentity,
} from "@noquitlingo/api";
import { getCalendarDateKey, resolveTimeZone } from "@noquitlingo/i18n";
import { newReadingProgressWriteId } from "../../utils/readingProgressOutbox";
import { LocalDataError } from "../contracts";
import { projectedRecord, readRecord } from "../records";
import { getLocalDataRuntime, type LocalDataRuntime } from "../runtime";
import { activityRecord, type SavedActivity } from "./activity";

export type LocalListeningSnapshot = Pick<
  ListeningSnapshotIngestV2Request,
  | "seq"
  | "client_ts_ms"
  | "position_seconds"
  | "playback_rate"
  | "is_playing"
  | "reason"
> & { is_interacting: boolean };
interface Session {
  episodeId: number;
  mode: ListeningMode;
  timezone: string;
  activityOwner?: "client" | "native";
  previous?: LocalListeningSnapshot;
}
interface Evidence {
  event_id: string;
  episode_id: number;
  listening_mode: ListeningMode;
  timezone: string;
  local_date: string;
  previous: LocalListeningSnapshot;
  current: LocalListeningSnapshot;
}
export const roundHalfEven = (value: number) => {
  const lower = Math.floor(value);
  return value - lower === 0.5 ? lower + (lower % 2) : Math.round(value);
};
export function localListeningSeconds(
  previous: LocalListeningSnapshot,
  current: LocalListeningSnapshot,
): number {
  const gap = (current.client_ts_ms - previous.client_ts_ms) / 1000;
  if (gap < 0 || gap > 86400 || current.seq <= previous.seq)
    throw new LocalDataError("invalid-data");
  if (!previous.is_playing && !previous.is_interacting) return 0;
  const moved =
    Math.abs(current.position_seconds - previous.position_seconds) > 0.1;
  if (
    !current.is_playing &&
    current.is_interacting &&
    current.reason === "manual" &&
    !moved &&
    gap >= 30
  )
    return 0;
  let elapsed = Math.min(30, gap);
  const advance = Math.min(
    gap,
    Math.max(0, current.position_seconds - previous.position_seconds) /
      previous.playback_rate,
  );
  if (elapsed >= 30 && advance > elapsed) elapsed = advance;
  return Math.max(0, roundHalfEven(elapsed));
}
/** Calendar boundaries use the session's IANA zone, including DST. Never divide
 * an interval using the current device zone after it has been recorded. */
export function splitListeningDays(end: number, seconds: number, zone: string) {
  let cursor = end - seconds * 1000,
    remaining = seconds;
  const result: Array<{ date: string; seconds: number }> = [];
  while (cursor < end) {
    const date = getCalendarDateKey(cursor, zone);
    let boundary = end;
    if (getCalendarDateKey(end - 1, zone) !== date) {
      let low = cursor,
        high = end;
      while (high - low > 1) {
        const mid = Math.floor((low + high) / 2);
        if (getCalendarDateKey(mid, zone) === date) low = mid;
        else high = mid;
      }
      boundary = high;
    }
    const amount =
      boundary === end
        ? remaining
        : Math.min(remaining, roundHalfEven((boundary - cursor) / 1000));
    if (amount > 0) result.push({ date, seconds: amount });
    remaining -= amount;
    cursor = boundary;
  }
  return result;
}
function projectSnapshot(
  input: ListeningSnapshotIngestV2Request,
): LocalListeningSnapshot {
  if (
    !Number.isSafeInteger(input.seq) ||
    input.seq < 1 ||
    !Number.isSafeInteger(input.client_ts_ms) ||
    input.client_ts_ms < 946684800000 ||
    input.client_ts_ms > 4102444800000 ||
    !Number.isFinite(input.position_seconds) ||
    input.position_seconds < 0 ||
    input.position_seconds > 10000000 ||
    !Number.isFinite(input.playback_rate) ||
    input.playback_rate < 0.25 ||
    input.playback_rate > 4 ||
    !["heartbeat", "pause", "hidden", "pagehide", "end", "manual"].includes(
      input.reason,
    )
  )
    throw new LocalDataError("invalid-data");
  return {
    seq: input.seq,
    client_ts_ms: input.client_ts_ms,
    position_seconds: input.position_seconds,
    playback_rate: input.playback_rate,
    is_playing: input.is_playing === true,
    is_interacting: input.is_interacting === true,
    reason: input.reason,
  };
}
export interface NativePodcastActivityInterval {
  eventId: string;
  episodeId: number;
  endedAtMs: number;
  seconds: number;
  timezone: string;
}
/** Transfer an exact native timing fact into the common journal. Native ack is
 * allowed only after this resolves. It never updates the playback cursor. */
export async function saveNativePodcastActivity(
  input: NativePodcastActivityInterval,
  isCurrent: () => boolean,
) {
  const runtime = getLocalDataRuntime();
  if (!runtime) throw new LocalDataError("storage-unavailable");
  const admission = runtime.getAdmission(),
    context = await runtime.context();
  if (!isCurrent() || admission?.epoch !== runtime.getAdmission()?.epoch)
    throw new LocalDataError("retired");
  if (
    !/^local:native-[a-f0-9-]{36}:2$/.test(input.eventId) ||
    !Number.isSafeInteger(input.episodeId) ||
    input.episodeId < 1 ||
    !Number.isSafeInteger(input.seconds) ||
    input.seconds < 1 ||
    input.seconds > 30
  )
    throw new LocalDataError("invalid-data");
  const current = projectSnapshot({
    session_id: `local:native`,
    seq: 2,
    client_ts_ms: input.endedAtMs,
    position_seconds: 0,
    playback_rate: 1,
    is_playing: false,
    reason: "pause",
  });
  const previous = {
    ...current,
    seq: 1,
    client_ts_ms: input.endedAtMs - input.seconds * 1000,
    is_playing: true,
  };
  const timezone = resolveTimeZone(input.timezone),
    contributions = splitListeningDays(
      input.endedAtMs,
      input.seconds,
      timezone,
    );
  const event: SavedActivity = {
    delivered: false,
    contributions,
    request: {
      event_id: input.eventId,
      source_type: "podcast",
      source_id: String(input.episodeId),
      mode: "podcast_normal",
      local_date: contributions[0].date,
      active_seconds_delta: input.seconds,
    },
  };
  const existing = await readRecord(context, "activity-events", input.eventId);
  if (existing) {
    const saved = existing.value as unknown as SavedActivity;
    if (
      JSON.stringify(saved.request) !== JSON.stringify(event.request) ||
      JSON.stringify(saved.contributions) !== JSON.stringify(contributions)
    )
      throw new LocalDataError("conflict");
    return;
  }
  if (!isCurrent()) throw new LocalDataError("retired");
  const evidence: Evidence = {
    event_id: input.eventId,
    episode_id: input.episodeId,
    listening_mode: "normal",
    timezone,
    local_date: contributions[0].date,
    previous,
    current,
  };
  await context.commit({
    origin: "local",
    upserts: [activityRecord(event)],
    operation: {
      id: input.eventId,
      command: "podcast.activity",
      collection: "activity-events",
      entityId: input.eventId,
      payload: projectedRecord("activity-events", input.eventId, {
        event,
        evidence,
      }).value,
      basis: null,
    },
  });
  void runtime.flush().catch(() => undefined);
}

export function registerPodcastActivity(runtime: LocalDataRuntime) {
  const flights = new Map<PodcastSessionIdentity, Promise<unknown>>();
  const sessions = new Map<
    PodcastSessionIdentity,
    { epoch: number; isCurrent: () => boolean }
  >();
  const unsubscribe = runtime.subscribe(() => {
    const epoch = runtime.getAdmission()?.epoch;
    for (const [id, owner] of sessions)
      if (owner.epoch !== epoch || !owner.isCurrent()) sessions.delete(id);
  });
  runtime.registerCommand({
    id: "podcast.context",
    async execute(operation, context) {
      try {
        await apiPost("/api/podcast/current-list/context", operation.payload, {
          signal: context.signal,
        });
        return { status: "acknowledged" };
      } catch (error) {
        if (
          error instanceof ApiError &&
          [400, 403, 404, 409, 410].includes(error.status)
        )
          return { status: "conflict" };
        throw error;
      }
    },
  });
  runtime.registerCommand({
    id: "podcast.activity",
    async execute(operation, context) {
      const { event, evidence } = operation.payload as unknown as {
        event: SavedActivity;
        evidence: Evidence;
      };
      try {
        const result = await apiPost<{ status: string; event_id: string }>(
          "/api/podcast/session/local-activity",
          evidence,
          { signal: context.signal },
        );
        if (result.status !== "ok" || result.event_id !== operation.id)
          throw new LocalDataError("invalid-data");
        return {
          status: "acknowledged",
          records: [activityRecord({ ...event, delivered: true })],
        };
      } catch (error) {
        if (error instanceof ApiError && error.status === 409)
          return { status: "conflict" };
        if (error instanceof ApiError && [403, 404, 410].includes(error.status))
          return { status: "restricted" };
        throw error;
      }
    },
  });
  const unbind = bindLocalPodcastSessions({
    async start(
      episodeId,
      mode,
      playbackContext,
      timezone,
      activityOwner = "client",
    ) {
      if (
        !Number.isSafeInteger(episodeId) ||
        episodeId < 1 ||
        !["normal", "intensive"].includes(mode)
      )
        throw new LocalDataError("invalid-data");
      const isCurrent = authService.captureLocalAdmissionGuard();
      const admission = runtime.getAdmission(),
        context = await runtime.context();
      if (
        !admission ||
        !isCurrent() ||
        admission.epoch !== runtime.getAdmission()?.epoch
      )
        throw new LocalDataError("retired");
      const sessionId: PodcastSessionIdentity = `local:${newReadingProgressWriteId().replace(/:/g, "-")}`;
      const session: Session = {
        episodeId,
        mode,
        activityOwner,
        timezone: resolveTimeZone(timezone),
      };
      const source = toSessionPlaybackPayload(episodeId, playbackContext);
      const sourceOrder = "source_order" in source ? source.source_order : null;
      if (
        (source.source_id?.length ?? 0) > 256 ||
        (sourceOrder?.query?.length ?? 0) > 256 ||
        !["ordered", "shuffle"].includes(source.order_mode)
      )
        throw new LocalDataError("invalid-data");
      const sourceContext = {
        episode_id: episodeId,
        source_type: source.source_type,
        source_id: source.source_id,
        order_mode: source.order_mode,
        source_order: sourceOrder ?? null,
      };
      const row = projectedRecord(
        "resource-snapshots",
        "podcast:playback-context",
        sourceContext,
      );
      await context.commit({
        origin: "local",
        upserts: [
          projectedRecord("activity-sessions", sessionId, session),
          row,
          projectedRecord("open-targets", "audio:active", {
            sourceType: "podcast",
            contentId: String(episodeId),
            trackIndex: 0,
          }),
        ],
        operation: {
          id: `${sessionId}:context`,
          command: "podcast.context",
          collection: row.collection,
          entityId: row.id,
          payload: row.value,
          basis: null,
        },
      });
      sessions.set(sessionId, { epoch: admission.epoch, isCurrent });
      runtime.wakeRecipe("audio:active");
      void runtime.flush().catch(() => undefined);
      return {
        session_id: sessionId,
        session_token: null,
        tracking_version: 3,
        started_at: new Date().toISOString(),
      };
    },
    ingest(input) {
      const admission = runtime.getAdmission();
      const owner = sessions.get(input.session_id);
      const work = (flights.get(input.session_id) ?? Promise.resolve())
        .catch(() => undefined)
        .then(async () => {
          const context = await runtime.context();
          if (
            !owner ||
            !owner.isCurrent() ||
            owner.epoch !== admission?.epoch ||
            admission?.epoch !== runtime.getAdmission()?.epoch
          )
            throw new LocalDataError("retired");
          const row = await readRecord(
            context,
            "activity-sessions",
            String(input.session_id),
          );
          if (!row) throw new LocalDataError("restricted");
          const session = row.value as unknown as Session,
            current = projectSnapshot(input);
          const response = {
            accepted: true,
            persistence: "local" as const,
            last_seq: current.seq,
          };
          if (session.previous && current.seq <= session.previous.seq) {
            if (
              current.seq === session.previous.seq &&
              JSON.stringify(current) !== JSON.stringify(session.previous)
            )
              throw new LocalDataError("conflict");
            return {
              ...response,
              accepted: false,
              last_seq: session.previous.seq,
            };
          }
          if (
            session.previous &&
            current.client_ts_ms < session.previous.client_ts_ms
          )
            return {
              ...response,
              accepted: false,
              last_seq: session.previous.seq,
            };
          const seconds =
            session.previous && session.activityOwner !== "native"
              ? localListeningSeconds(session.previous, current)
              : 0;
          const sessionRecord = projectedRecord(
            "activity-sessions",
            String(input.session_id),
            { ...session, previous: current },
          );
          if (seconds && session.previous) {
            const contributions = splitListeningDays(
              current.client_ts_ms,
              seconds,
              session.timezone,
            );
            const eventId = `${input.session_id}:${current.seq}`;
            const event: SavedActivity = {
              delivered: false,
              contributions,
              request: {
                event_id: eventId,
                source_type: "podcast",
                source_id: String(session.episodeId),
                mode:
                  session.mode === "intensive"
                    ? "podcast_intensive"
                    : "podcast_normal",
                local_date: contributions[0].date,
                active_seconds_delta: seconds,
              },
            };
            const evidence: Evidence = {
              event_id: eventId,
              episode_id: session.episodeId,
              listening_mode: session.mode,
              timezone: session.timezone,
              local_date: contributions[0].date,
              previous: session.previous,
              current,
            };
            const payload = projectedRecord("activity-events", eventId, {
              event,
              evidence,
            }).value;
            await context.commit({
              origin: "local",
              upserts: [sessionRecord, activityRecord(event)],
              operation: {
                id: eventId,
                command: "podcast.activity",
                collection: "activity-events",
                entityId: eventId,
                payload,
                basis: null,
              },
            });
            void runtime.flush().catch(() => undefined);
          } else
            await context.commit({ origin: "local", upserts: [sessionRecord] });
          // This is local persistence, not a server aggregate acknowledgment.
          return response;
        })
        .finally(() => {
          if (flights.get(input.session_id) === work)
            flights.delete(input.session_id);
        });
      flights.set(input.session_id, work);
      return work;
    },
  });
  return () => {
    unbind();
    unsubscribe();
    sessions.clear();
    flights.clear();
  };
}
