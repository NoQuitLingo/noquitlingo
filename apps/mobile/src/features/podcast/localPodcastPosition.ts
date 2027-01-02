import {
  readMobilePodcastPosition,
  withPodcastPosition,
} from "@noquitlingo/shared/local-data";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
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

/** MMKV holds normal playback checkpoints. The scoped position journal also
 * covers intensive listening and iOS seeks that are not yet acknowledged. */
export async function readMobilePodcastCursor(
  scopeId: string,
  episodeId: number,
  cacheScope: string | null,
) {
  const local = await readLocalPodcastPosition(scopeId, episodeId);
  if (!cacheScope) return local ?? null;
  try {
    const journal = await readMobilePodcastPosition(episodeId, cacheScope);
    return journal
      ? withPodcastPosition(local ?? {}, journal)
      : (local ?? null);
  } catch (error) {
    reportMobileActionFailure(error, {
      operation: "podcast.position.device_resume",
      severity: "warning",
    });
    return local ?? null;
  }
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
  const saved = previous ? withPodcastPosition(previous, position) : position;
  mobileStorage.setItem(key, JSON.stringify(saved));
  return saved;
}
