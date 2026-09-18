import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { playerCoreResource } from "@lumoralingo/shared/client-cache";
import {
  useAudiobookSubtitleUpdates,
  usePodcastSubtitleUpdates,
} from "@lumoralingo/shared";
import { audiobookApi } from "@lumoralingo/api";
import { authFetch } from "../../api/auth";
import { getContentPlayerBundle } from "../../api/contentPlayer";
import {
  desktopLocalAudiobookSharesActiveBackend,
  tryGetDesktopLocalAudiobookBundle,
} from "../../api/audiobookLocalContent";
import type { AudiobookContentOrigin } from "../../api/audiobook";
import type { ContentBundle } from "../../components/content/types";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { useWebClientReadModel } from "../../hooks/useWebClientReadModel";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";

const INVALID_LINK = new Error("incomplete_content_link");

/** Keep the existing local-content plane ahead of remote cache/transport.
 * Local replies are already on-device and never persist their ephemeral port. */
export function useUnifiedPlayerCore(options: {
  sourceType?: string;
  contentId?: string;
  audiobookTrackIndex: number;
  audiobookOrigin: AudiobookContentOrigin;
  reloadVersion: number;
}) {
  const {
    sourceType,
    contentId,
    audiobookTrackIndex,
    audiobookOrigin,
    reloadVersion,
  } = options;
  const cache = getWebClientCache();
  const subscribe = useCallback(
    (listener: () => void) => cache.subscribe(listener),
    [cache],
  );
  const scope = useSyncExternalStore(
    subscribe,
    () => cache.getScope(),
    () => null,
  );
  const { locale } = useI18n();
  const identity = JSON.stringify([
    scope,
    sourceType,
    contentId,
    audiobookTrackIndex,
    audiobookOrigin,
  ]);
  const supported = sourceType === "audiobook" || sourceType === "podcast";
  const validLink = Boolean(
    sourceType &&
    contentId &&
    Number.isSafeInteger(audiobookTrackIndex) &&
    audiobookTrackIndex >= 0 &&
    (sourceType !== "podcast" ||
      (/^[1-9]\d*$/.test(contentId!) &&
        Number.isSafeInteger(Number(contentId)))),
  );
  const localProbe = sourceType === "audiobook" && audiobookOrigin !== "remote";
  const [local, setLocal] = useState<{
    identity: string;
    bundle?: ContentBundle;
    remote?: boolean;
    error?: unknown;
    sharesActiveBackend?: boolean;
  }>();
  const [localReload, setLocalReload] = useState(0);
  useEffect(() => {
    if (
      !scope ||
      !validLink ||
      !contentId ||
      !sourceType ||
      (supported && !localProbe)
    )
      return;
    const controller = new AbortController();
    setLocal((previous) =>
      previous?.identity === identity ? previous : undefined,
    );
    void (async () => {
      try {
        const params = new URLSearchParams({
          track: String(audiobookTrackIndex),
        });
        const result =
          localProbe && audiobookOrigin === "auto"
            ? await tryGetDesktopLocalAudiobookBundle<ContentBundle>(
                `/api/content/audiobook/${encodeURIComponent(contentId)}?${params}`,
                { signal: controller.signal },
              )
            : ((await getContentPlayerBundle(sourceType, contentId, params, {
                signal: controller.signal,
                audiobookOrigin,
              })) as ContentBundle);
        if (!controller.signal.aborted && cache.getScope() === scope) {
          setLocal({
            identity,
            ...(result ? { bundle: result } : { remote: true }),
          });
          if (result && localProbe) {
            const sharesActiveBackend =
              await desktopLocalAudiobookSharesActiveBackend();
            if (!controller.signal.aborted && cache.getScope() === scope)
              setLocal({ identity, bundle: result, sharesActiveBackend });
          }
        }
      } catch (error) {
        if (!controller.signal.aborted && cache.getScope() === scope)
          setLocal({ identity, error });
      }
    })();
    return () => controller.abort();
  }, [
    cache,
    scope,
    identity,
    contentId,
    sourceType,
    audiobookTrackIndex,
    audiobookOrigin,
    localProbe,
    supported,
    reloadVersion,
    localReload,
    validLink,
  ]);
  const currentLocal = local?.identity === identity ? local : undefined;
  const remoteEnabled = Boolean(
    scope && validLink && supported && (!localProbe || currentLocal?.remote),
  );
  const resource = playerCoreResource(authFetch, {
    sourceType: sourceType === "audiobook" ? "audiobook" : "podcast",
    contentId: supported && validLink ? contentId! : "1",
    trackIndex: validLink ? audiobookTrackIndex : 0,
    locale,
  });
  const remote = useWebClientReadModel(resource, remoteEnabled);
  const coreBundle = (currentLocal?.bundle ?? remote.data.value) as
    ContentBundle | undefined;
  const usesLocalAudiobookMedia = Boolean(
    sourceType === "audiobook" && localProbe && currentLocal?.bundle,
  );
  const [liveAudiobookMedia, setLiveAudiobookMedia] = useState<{
    identity: string;
    audioUrl?: string;
    error?: unknown;
  }>();
  useEffect(() => {
    if (
      sourceType !== "audiobook" ||
      !contentId ||
      !coreBundle ||
      usesLocalAudiobookMedia
    ) {
      setLiveAudiobookMedia(undefined);
      return;
    }
    const controller = new AbortController();
    setLiveAudiobookMedia((previous) =>
      previous?.identity === identity ? previous : { identity },
    );
    void audiobookApi
      .getMediaAccess(contentId, audiobookTrackIndex, {
        signal: controller.signal,
      })
      .then((access) => {
        if (controller.signal.aborted || cache.getScope() !== scope) return;
        const fragment =
          typeof coreBundle.audio_url === "string" &&
          coreBundle.audio_url.includes("#")
            ? `#${coreBundle.audio_url.split("#").slice(1).join("#")}`
            : "";
        setLiveAudiobookMedia({
          identity,
          audioUrl: `${resolveBackendResourceUrl(access.audio_url, { accessTokenFallback: "never" })}${fragment}`,
        });
      })
      .catch((error) => {
        if (!controller.signal.aborted && cache.getScope() === scope)
          setLiveAudiobookMedia({ identity, error });
      });
    return () => controller.abort();
  }, [
    audiobookTrackIndex,
    cache,
    contentId,
    coreBundle,
    identity,
    scope,
    sourceType,
    usesLocalAudiobookMedia,
  ]);
  const currentLiveMedia =
    liveAudiobookMedia?.identity === identity ? liveAudiobookMedia : undefined;
  const needsLiveAudiobookMedia = Boolean(
    sourceType === "audiobook" && coreBundle && !usesLocalAudiobookMedia,
  );
  const bundle: ContentBundle | undefined =
    needsLiveAudiobookMedia && currentLiveMedia?.audioUrl
      ? {
          ...(coreBundle as ContentBundle),
          audio_url: currentLiveMedia.audioUrl,
        }
      : needsLiveAudiobookMedia
        ? undefined
        : coreBundle;
  const { refresh: refreshRemote } = remote.actions;
  const refreshCore = useCallback(() => {
    if (currentLocal?.bundle || currentLocal?.error)
      setLocalReload((value) => value + 1);
    else return refreshRemote();
  }, [currentLocal?.bundle, currentLocal?.error, refreshRemote]);
  const subtitleUpdates = useAudiobookSubtitleUpdates({
    cache,
    request: authFetch,
    bookId: contentId,
    track: audiobookTrackIndex,
    currentRevision: bundle
      ? String(bundle.metadata?.subtitle_revision ?? "unknown")
      : undefined,
    refreshCore,
    isCoreRefreshing: remoteEnabled && remote.data.isRefreshing,
    enabled:
      sourceType === "audiobook" &&
      Boolean(remoteEnabled || currentLocal?.sharesActiveBackend),
    queryClient: getWebClientReadQueryClient(),
  });
  const { retry: retrySubtitleStatus } = subtitleUpdates.actions;
  const podcastUpdates = usePodcastSubtitleUpdates({
    cache,
    request: authFetch,
    episodeId:
      validLink && sourceType === "podcast" ? Number(contentId) : undefined,
    currentRevision: bundle
      ? String(bundle.metadata?.transcript_revision ?? "unknown")
      : remote.data.error
        ? "missing"
        : undefined,
    refreshCore,
    isCoreRefreshing: remote.data.isRefreshing,
    enabled: sourceType === "podcast" && remoteEnabled,
    queryClient: getWebClientReadQueryClient(),
  });
  const { retry: retryPodcastStatus } = podcastUpdates.actions;
  const refresh = useCallback(() => {
    if (sourceType === "audiobook") void retrySubtitleStatus();
    if (sourceType === "podcast") void retryPodcastStatus();
    return refreshCore();
  }, [refreshCore, retrySubtitleStatus, retryPodcastStatus, sourceType]);
  return {
    identity,
    scope,
    bundle: bundle as ContentBundle | undefined,
    error: !validLink
      ? INVALID_LINK
      : (currentLocal?.error ??
        currentLiveMedia?.error ??
        (remoteEnabled ? remote.data.error : null)),
    loading: Boolean(
      validLink &&
      !bundle &&
      !currentLocal?.error &&
      !currentLiveMedia?.error &&
      ((needsLiveAudiobookMedia && !currentLiveMedia?.audioUrl) ||
        !remoteEnabled ||
        remote.data.isLoading),
    ),
    refreshFailed: Boolean(
      remote.data.cacheResult?.refreshFailed ||
      subtitleUpdates.data.error ||
      podcastUpdates.data.error,
    ),
    refresh,
    transcriptionStatus: subtitleUpdates.data.status,
  };
}
