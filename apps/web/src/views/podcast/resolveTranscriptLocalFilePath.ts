import { isDesktopRuntime } from "../../utils/desktopBridge";
import { resolveDesktopExportedAudioPathForPlayback } from "../../utils/desktopAudioLibrary";

export async function resolveTranscriptLocalFilePath(
  episodeId: number,
): Promise<string | null> {
  if (!isDesktopRuntime()) {
    return null;
  }

  // Keep transcription aligned with playback path resolution so a moved
  // desktop download directory can still be re-indexed on demand.
  return resolveDesktopExportedAudioPathForPlayback(episodeId);
}
