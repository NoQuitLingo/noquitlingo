import type {
  Media3PlaybackLedgerEvent,
  Media3PcmPlaybackStatus,
} from "../features/podcast/media3Audio";

export const MEDIA3_DIAGNOSTIC_EVENT_TYPES = new Set([
  "queue_seeded",
  "queue_appended",
  "item_started",
  "item_completed",
  "media_item_transition",
  "play_when_ready_changed",
  "playback_suppression_reason_changed",
  "position_discontinuity",
  "timeline_changed",
  "playback_state",
  "startup_stalled",
  "initial_source_fallback",
  "player_error",
  "player_recovery_scheduled",
  "player_recovery_started",
  "player_recovery_completed",
  "player_recovery_failed",
  "player_recovery_skipped",
  "player_manual_retry_started",
  "player_manual_retry_completed",
  "start_failed",
]);

export const MEDIA3_LEDGER_LOGGED_EVENT_TYPES = new Set([
  "session_controller_connected",
  "session_player_command",
  "playback_state_changed",
  "play_when_ready_changed",
  "playback_suppression_reason_changed",
  "startup_stalled",
  "initial_source_fallback",
  "player_error",
  "player_recovery_scheduled",
  "player_recovery_started",
  "player_recovery_completed",
  "player_recovery_failed",
  "player_recovery_skipped",
  "player_manual_retry_started",
  "player_manual_retry_completed",
  "playback_failed",
  "stop_from_bridge",
  "service_destroyed",
]);

export function getMedia3LedgerSeq(event: Media3PlaybackLedgerEvent) {
  const seq = Number(event.nativeSeq);
  return Number.isInteger(seq) && seq > 0 ? seq : null;
}

export function isActionableMedia3LedgerEvent(
  event: Media3PlaybackLedgerEvent,
) {
  return (
    event.type === "media_item_transition" ||
    event.type === "item_completed" ||
    event.type === "progress_checkpoint" ||
    event.type === "playback_failed"
  );
}

export function getContiguousMedia3LedgerAckSeq(
  events: Media3PlaybackLedgerEvent[],
  processedSeqs: Set<number>,
  skippableSeqs: Set<number>,
) {
  const orderedSeqs = [
    ...new Set(
      events
        .map((event) => getMedia3LedgerSeq(event))
        .filter((seq): seq is number => seq !== null),
    ),
  ].sort((left, right) => left - right);
  let ackSeq = 0;
  for (const seq of orderedSeqs) {
    if (!processedSeqs.has(seq) && !skippableSeqs.has(seq)) {
      break;
    }
    ackSeq = seq;
  }
  return ackSeq;
}

export function getMedia3LedgerEventPositionSeconds(
  event: Media3PlaybackLedgerEvent,
) {
  const positionMs = Number(event.positionMs ?? 0);
  return Number.isFinite(positionMs) ? Math.max(0, positionMs / 1000) : 0;
}

export function parseMedia3EpisodeId(mediaId: string | undefined | null) {
  const normalizedMediaId = mediaId?.trim();
  if (!normalizedMediaId) return null;
  const match = normalizedMediaId.match(/^(?:podcast:)?(\d+)$/);
  if (!match) return null;
  const episodeId = Number(match[1]);
  return Number.isFinite(episodeId) && episodeId > 0 ? episodeId : null;
}

export function getMedia3LedgerEventEpisodeId(
  event: Media3PlaybackLedgerEvent,
) {
  return parseMedia3EpisodeId(event.currentMediaId);
}

export function getMedia3StatusEpisodeId(status: Media3PcmPlaybackStatus) {
  return parseMedia3EpisodeId(status.mediaId);
}
