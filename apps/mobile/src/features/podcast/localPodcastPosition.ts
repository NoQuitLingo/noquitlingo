import type { PodcastEpisode } from "@noquitlingo/api";
import { mobileStorage, mobileStorageAsync } from "../../lib/mmkvStorage";

type Position = {
  position_seconds: number;
  position_updated_at_ms?: number;
  is_finished?: boolean;
};

function parsePosition(raw: string | null): Position | undefined {
  if (!raw) return;
  try {
    const value = JSON.parse(raw);
    // Existing scoped numeric cursors have no observation time. They are a
    // fallback only, never evidence that a newer server rewind is stale.
    if (typeof value === "number" && Number.isFinite(value) && value >= 0)
      return { position_seconds: value };
    if (
      Number.isFinite(value?.position_seconds) &&
      value.position_seconds >= 0 &&
      Number.isFinite(value.position_updated_at_ms) &&
      value.position_updated_at_ms > 0
    )
      return {
        position_seconds: value.position_seconds,
        position_updated_at_ms: value.position_updated_at_ms,
        is_finished: value.is_finished === true,
      };
  } catch {
    // A corrupt cursor must not prevent playback.
  }
}

function positionKey(scopeId: string, episodeId: number) {
  return ["mobile:podcast:position", scopeId, episodeId].join(":");
}

export async function readLocalPodcastPosition(
  scopeId: string,
  episodeId: number,
) {
  const raw = await mobileStorageAsync
    .getItem(positionKey(scopeId, episodeId))
    .catch(() => null);
  return parsePosition(raw);
}

export function writeLocalPodcastPosition(
  scopeId: string,
  episodeId: number,
  position: Position & { position_updated_at_ms: number },
) {
  const key = positionKey(scopeId, episodeId);
  // Compare and write synchronously in MMKV. A late journal acknowledgement
  // must not replace a seek made while the request was in flight.
  const previous = parsePosition(mobileStorage.getItem(key));
  const latest =
    previous?.position_updated_at_ms &&
    previous.position_updated_at_ms > position.position_updated_at_ms
      ? previous
      : position;
  const saved = {
    ...latest,
    is_finished: Boolean(previous?.is_finished || position.is_finished),
  };
  mobileStorage.setItem(key, JSON.stringify(saved));
  return saved;
}

export function withPodcastPosition(
  episode: PodcastEpisode,
  position: Position | undefined,
): PodcastEpisode {
  if (
    !position ||
    !Number.isFinite(position.position_seconds) ||
    position.position_seconds < 0
  )
    return episode;
  const finished = Boolean(episode.is_finished || position.is_finished);
  if (
    episode.position_updated_at_ms &&
    episode.position_updated_at_ms >= (position.position_updated_at_ms ?? 0)
  )
    return finished && !episode.is_finished
      ? { ...episode, is_finished: true }
      : episode;
  const seconds = position.position_seconds;
  const duration = Number(episode.duration_seconds);
  // An EOF cursor alone is not proof of completion. Explicit completions use
  // AudioService's existing finished/replay handling, including mid-track replays.
  return {
    ...episode,
    position_seconds:
      !finished && duration > 0 && seconds >= duration ? 0 : seconds,
    ...(position.position_updated_at_ms
      ? { position_updated_at_ms: position.position_updated_at_ms }
      : {}),
    is_finished: finished,
  };
}
