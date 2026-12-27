import type { AudioPlayer } from "expo-audio";
import {
  parseActualPlayingSnapshot,
  type ActualPlayingSnapshot,
} from "@noquitlingo/shared/telemetry";

/** A fresh synchronous native read, never the hook's queued/cached status. */
export function readExpoActualPlaying(
  player: Pick<AudioPlayer, "currentStatus"> | null,
): ActualPlayingSnapshot | null {
  if (!player) return null;
  try {
    const status = player.currentStatus as {
      actualPlayingSnapshot?: unknown;
    };
    return parseActualPlayingSnapshot(status.actualPlayingSnapshot);
  } catch {
    // Released handles and older binaries do not affect functional playback.
    return null;
  }
}
