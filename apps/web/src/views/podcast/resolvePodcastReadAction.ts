import { authService } from "@noquitlingo/api";
import {
  resolvePodcastReadEpisode,
  type PodcastPosition,
} from "@noquitlingo/shared/local-data";
import { getValidatedDesktopExportedAudioPath } from "../../utils/desktopAudioLibrary";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { isEpisodeOffline } from "../../utils/offline";
import { getPodcastEpisodeOfflineKey } from "../../utils/podcastOfflineIdentity";

export interface PodcastReadActionEpisode extends PodcastPosition {
  id: number;
  title: string;
  audio_url: string;
  progress_percent?: number | null;
  transcript_status?: string;
}

export async function resolvePodcastReadAction(
  display: PodcastReadActionEpisode,
  options: {
    allowDownloadedAudio: boolean;
    localOnly: boolean;
    proxyPlaybackEnabled?: boolean;
    expectedScope: string | null;
    signal: AbortSignal;
  },
): Promise<{
  episode: PodcastReadActionEpisode;
  startPosition: number | null;
}> {
  const current = authService.captureRuntimeGuard();
  const isCurrent = () =>
    current() &&
    !!options.expectedScope &&
    authService.getSessionScope() === options.expectedScope;
  const { episode } = await resolvePodcastReadEpisode<PodcastReadActionEpisode>(
    display.id,
    {
      scope: options.expectedScope ?? "",
      intent: options.allowDownloadedAudio ? "play" : "fresh",
      localOnly: options.localOnly,
      proxyPlaybackEnabled: options.proxyPlaybackEnabled ?? false,
      isCurrent,
      signal: options.signal,
      readOwned: async () => {
        const key = getPodcastEpisodeOfflineKey(display.id);
        const file =
          isDesktopRuntime() &&
          (await getValidatedDesktopExportedAudioPath(display.id));
        if (!file && (!isCurrent() || !key || !(await isEpisodeOffline(key))))
          return;
        // Do not promote the display row's preview or use its URL if the file disappears.
        const {
          position_seconds: _position,
          position_updated_at_ms: _observedAt,
          progress_percent: _progress,
          is_finished: _finished,
          ...core
        } = display;
        return { ...core, audio_url: "" };
      },
    },
  );
  // The player owns resume (including IndexedDB and the Local-Only sidecar).
  return { episode, startPosition: null };
}
