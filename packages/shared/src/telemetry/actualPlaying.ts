import { isRecord } from "./contracts";

/** Ephemeral native elapsed-time scalars. Never an event, identity or disk record. */
export interface ActualPlayingSnapshot {
  epoch: string;
  sampledAtMs: number;
  actualPlayingMs: number;
}

/** Older binaries/malformed snapshots are unavailable, never position fallbacks. */
export function parseActualPlayingSnapshot(
  value: unknown,
): ActualPlayingSnapshot | null {
  if (
    !isRecord(value) ||
    typeof value.epoch !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(value.epoch) ||
    typeof value.sampledAtMs !== "number" ||
    !Number.isFinite(value.sampledAtMs) ||
    value.sampledAtMs < 0 ||
    value.sampledAtMs > Number.MAX_SAFE_INTEGER ||
    typeof value.actualPlayingMs !== "number" ||
    !Number.isFinite(value.actualPlayingMs) ||
    value.actualPlayingMs < 0 ||
    value.actualPlayingMs > value.sampledAtMs
  )
    return null;
  return {
    epoch: value.epoch,
    sampledAtMs: value.sampledAtMs,
    actualPlayingMs: value.actualPlayingMs,
  };
}
