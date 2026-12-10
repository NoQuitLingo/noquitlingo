import {
  authService,
  podcastApi,
  runWithRequestDeadline,
} from "@lumoralingo/api";
import { getValidatedDesktopExportedAudioPath } from "../../utils/desktopAudioLibrary";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { isEpisodeOffline } from "../../utils/offline";
import { getPodcastEpisodeOfflineKey } from "../../utils/podcastOfflineIdentity";
import { getLocalPosition } from "../../utils/localProgress";

export interface PodcastReadActionEpisode {
  id: number;
  title: string;
  audio_url: string;
  duration_seconds?: number;
  position_seconds?: number;
  progress_percent?: number | null;
  is_finished?: boolean;
  transcript_status?: string;
}

/** Display rows are not business state. Resolve new downloads from the current
 * domain API; playback may use explicitly owned files and the position owner.
 * Never discover/adopt a file by episode filename or trust a download badge. */
export async function resolvePodcastReadAction(
  display: PodcastReadActionEpisode,
  options: {
    allowDownloadedAudio: boolean;
    localOnly: boolean;
    expectedScope: string | null;
    signal: AbortSignal;
  },
): Promise<{
  episode: PodcastReadActionEpisode;
  startPosition: number | null;
}> {
  const isCurrent = authService.captureRuntimeGuard();
  const assertCurrent = (signal: AbortSignal) => {
    if (
      signal.aborted ||
      !isCurrent() ||
      !options.expectedScope ||
      authService.getSessionScope() !== options.expectedScope
    )
      throw Object.assign(new Error("Podcast action cancelled"), {
        name: "AbortError",
      });
  };
  return runWithRequestDeadline(
    async (signal) => {
      assertCurrent(signal);
      if (!Number.isSafeInteger(display.id) || display.id <= 0)
        throw new Error("Podcast episode is unavailable");
      if (options.allowDownloadedAudio) {
        const key = getPodcastEpisodeOfflineKey(display.id);
        const desktop = isDesktopRuntime();
        const ownedFile = desktop
          ? await getValidatedDesktopExportedAudioPath(display.id)
          : null;
        assertCurrent(signal);
        const ownedCache =
          !ownedFile && key ? await isEpisodeOffline(key) : false;
        assertCurrent(signal);
        if (ownedFile || ownedCache) {
          // Desktop playback reconciles the admitted cursor itself with a
          // short server deadline for owned files, falling back offline.
          const loadCursorInPlayer = desktop || options.localOnly;
          const local = loadCursorInPlayer
            ? null
            : await getLocalPosition(display.id);
          assertCurrent(signal);
          // Explicit offline playback cannot use the disposable preview's progress
          // or completion. Missing local cursor means an ordinary start at zero.
          const seconds = local?.position ?? local?.current_position ?? 0;
          const duration = display.duration_seconds ?? 0;
          const position =
            Number.isFinite(seconds) &&
            seconds >= 0 &&
            !(duration > 0 && seconds >= duration)
              ? seconds
              : 0;
          const {
            position_seconds: _position,
            progress_percent: _progress,
            is_finished: _finished,
            ...core
          } = display;
          return {
            episode: { ...core, audio_url: "" },
            startPosition: loadCursorInPlayer ? null : position,
          };
        }
      }
      assertCurrent(signal);
      // The actual backend contract is POST /episodes/batch, not the historical
      // web getEpisodeDetail helper's nonexistent GET /episode/{id} route.
      const episode = await podcastApi.getEpisode(display.id, { signal });
      assertCurrent(signal);
      if (episode.id !== display.id || !episode.audio_url)
        throw new Error("Podcast action metadata is unavailable");
      return { episode, startPosition: null };
    },
    15_000,
    options.signal,
  );
}
