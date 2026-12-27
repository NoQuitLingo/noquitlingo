import { useEffect, useState } from "react";
import { podcastApi, runWithRequestDeadline } from "@noquitlingo/api";
import { useCacheAdmission } from "@noquitlingo/shared";
import { cacheReadErrorForStatus } from "@noquitlingo/shared/client-cache";
import { getWebClientCache } from "../../lib/webClientCache";
import { InsecurePodcastAudioError } from "@noquitlingo/shared/podcast-media";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { onDesktopPodcastMediaFailure } from "../../utils/desktopBridge";
import {
  resolvePodcastAudioSource,
  type ResolvedPodcastAudioSource,
} from "./podcastAudioSource";

/** A live playback owner, independent of cached subtitles and every progress
 * authority (normal playback, intensive listening, and review sessions). */
export function usePodcastPlaybackSource({
  episodeId,
  proxyPlaybackEnabled = false,
  reloadVersion = 0,
}: {
  episodeId?: number;
  proxyPlaybackEnabled?: boolean;
  reloadVersion?: number;
}) {
  const desktopRuntime = useOptionalDesktopRuntime();
  const preferBackendAudioProxy =
    desktopRuntime?.desktopRuntimeMode !== "local-only" && proxyPlaybackEnabled;
  const cache = getWebClientCache();
  const admission = useCacheAdmission(cache);
  const { scope, epoch } = admission;
  const identity = JSON.stringify([
    scope,
    epoch,
    episodeId,
    preferBackendAudioProxy,
    reloadVersion,
  ]);
  const enabled = Boolean(
    scope && Number.isSafeInteger(episodeId) && episodeId! > 0,
  );
  const [audio, setAudio] = useState<{
    identity: string;
    result?: ResolvedPodcastAudioSource;
    resolvingRemote?: boolean;
    error?: unknown;
  }>();
  useEffect(() => {
    if (!enabled || !scope || !episodeId) return;
    const controller = new AbortController();
    let ownedUrl: string | undefined;
    let releaseTransport: (() => void) | undefined;
    let unsubscribeFailure: (() => void) | undefined;
    setAudio(undefined);
    const current = () =>
      !controller.signal.aborted && cache.getAdmission() === admission;
    const release = () => {
      if (ownedUrl) URL.revokeObjectURL(ownedUrl);
      ownedUrl = undefined;
      unsubscribeFailure?.();
      unsubscribeFailure = undefined;
      releaseTransport?.();
      releaseTransport = undefined;
    };
    const adopt = (resolved: ResolvedPodcastAudioSource) => {
      const url =
        resolved.ownedObjectUrl ??
        (resolved.audioUrl.startsWith("blob:") ? resolved.audioUrl : undefined);
      if (!current()) {
        if (url) URL.revokeObjectURL(url);
        resolved.release?.();
        return false;
      }
      ownedUrl = url;
      releaseTransport = resolved.release;
      if (resolved.source === "desktop-remote") {
        unsubscribeFailure = onDesktopPodcastMediaFailure(({ mediaUrl }) => {
          if (current() && mediaUrl === resolved.audioUrl)
            setAudio({ identity, error: new InsecurePodcastAudioError() });
        });
      }
      return true;
    };
    void (async () => {
      try {
        // Empty remote URL probes only the existing explicit-download owners.
        let resolved = await resolvePodcastAudioSource(episodeId, "");
        if (!adopt(resolved)) return;
        if (!resolved.audioUrl) {
          // A download miss lets the shared transcript load without waiting
          // for publisher metadata or a playback credential.
          setAudio({ identity, resolvingRemote: true });
          const episode = await runWithRequestDeadline(
            (signal) => podcastApi.getEpisode(episodeId, { signal }),
            15_000,
            controller.signal,
          );
          if (!current()) return;
          if (episode.id !== episodeId || !episode.audio_url)
            throw new Error("playback_unavailable");
          resolved = await resolvePodcastAudioSource(
            episodeId,
            episode.audio_url,
            { proxyPlaybackEnabled: preferBackendAudioProxy },
          );
          if (!adopt(resolved)) return;
        }
        if (current()) setAudio({ identity, result: resolved });
      } catch (error) {
        release();
        if (!current()) return;
        const status = (error as { status?: number })?.status;
        if (status && [401, 403, 404, 410].includes(status)) {
          await cache.invalidateScope(
            scope,
            ["player-core"],
            cacheReadErrorForStatus(status).code as
              "unauthorized" | "forbidden" | "not-found",
          );
        }
        if (current()) setAudio({ identity, error });
      }
    })();
    return () => {
      controller.abort();
      release();
    };
  }, [
    admission,
    cache,
    enabled,
    scope,
    identity,
    episodeId,
    preferBackendAudioProxy,
    reloadVersion,
  ]);
  const currentAudio =
    enabled && audio?.identity === identity ? audio : undefined;
  return {
    scope,
    identity,
    result: currentAudio?.result,
    owned:
      currentAudio?.result?.source === "desktop-file" ||
      currentAudio?.result?.source === "cache",
    error: currentAudio?.error,
    probingDownload: enabled && !currentAudio,
    pending:
      enabled && (!currentAudio || currentAudio.resolvingRemote === true),
  };
}
