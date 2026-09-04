import * as podcastApi from "../../api/podcast";
import {
  registerDesktopRepairedAudio,
  type DesktopAudioRepair,
} from "../../utils/desktopAudioLibrary";
import {
  getLatestPosition,
  savePositionLocal,
} from "../../utils/localProgress";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { clearStoredSubtitleOffset } from "../player/useSubtitleOffset";

export type PodcastPlaybackAudioRepair = DesktopAudioRepair;

export function mapPlaybackPositionAfterRepair(
  positionSeconds: number,
  repair: PodcastPlaybackAudioRepair,
): number {
  const position = Math.max(0, Number(positionSeconds) || 0);
  const sourceDuration = repair.sourceDurationSeconds;
  const repairedDuration = repair.repairedDurationSeconds;
  if (
    !Number.isFinite(sourceDuration) ||
    sourceDuration <= 0 ||
    !Number.isFinite(repairedDuration) ||
    repairedDuration <= 0
  ) {
    return position;
  }

  return Math.min(
    repairedDuration,
    Math.max(0, position * (repairedDuration / sourceDuration)),
  );
}

export async function applyPodcastPlaybackAudioRepair({
  episodeId,
  repair,
}: {
  episodeId: number;
  repair: PodcastPlaybackAudioRepair;
}): Promise<void> {
  await registerDesktopRepairedAudio(episodeId, repair);
  clearStoredSubtitleOffset("podcast", String(episodeId));

  try {
    const latest = await getLatestPosition(episodeId);
    if (latest.position <= 0) {
      return;
    }

    const mappedPosition = mapPlaybackPositionAfterRepair(
      latest.position,
      repair,
    );
    await savePositionLocal(episodeId, mappedPosition, 1, latest.isFinished);
    await podcastApi.syncPosition(episodeId, {
      position: mappedPosition,
      duration: repair.repairedDurationSeconds,
      isFinished: latest.isFinished,
      playbackRate: 1,
    });
  } catch (error) {
    // The repaired asset is already authoritative. Progress migration is
    // best-effort and can be reconciled by the normal player sync later.
    reportWebActionFailure(error, {
      operation: "podcast.audio_repair.progress_migrate",
      severity: "warning",
    });
  }
}
