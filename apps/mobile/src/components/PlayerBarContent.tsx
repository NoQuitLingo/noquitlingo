import {
  useRouter,
  usePathname,
  useSegments,
  useGlobalSearchParams,
} from "expo-router";
import { useAnimatedReaction, useAnimatedRef } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { View } from "react-native";
import { useMobileOverlayLayout } from "../lib/mobileWindowInsets";
import {
  usePodcastStore,
  selectIsPlaying,
  useDownloadStore,
} from "@noquitlingo/store";
import { audioService } from "../services/AudioService";
import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import { mobileStorage } from "../lib/mmkvStorage";
import {
  isTabNavigatorPath,
  getAudiobookPlayerCollapseFallback,
  getPodcastPlayerCollapseFallback,
  mobileRoutes,
  shouldHideGlobalPlayerBar,
} from "../navigation/routes";
import {
  audiobookPlayerKey,
  getNormalPlaybackKind,
  getPlaybackStatus,
  podcastPlayerKey,
  useNormalPlaybackKind,
} from "../features/player/normalPlayback";
import { PlayerBarView } from "./PlayerBarView";
import { MiniPlayerProgressRing } from "./ui/MiniPlayerProgressRing";
import {
  MINI_PLAYER_DOCKED_ARTWORK_RADIUS_RATIO,
  MINI_PLAYER_EXPANDED_EDGE_ARTWORK_RADIUS_RATIO,
  MINI_PLAYER_FOLDED_ARTWORK_RADIUS_RATIO,
} from "./ui/miniPlayerDockGeometry";
import {
  CurrentPodcastArtworkImage,
  useCurrentPodcastArtworkEdgeSource,
} from "../features/podcast/CurrentPodcastArtwork";
import { usePlayerCoverTransition } from "../features/player/PlayerCoverTransition";
import {
  PodcastCurrentListModal,
  playPodcastCurrentListItem,
} from "../features/podcast/PodcastCurrentListModal";
import type {
  PodcastCurrentListItem,
  PodcastCurrentListResponse,
} from "@noquitlingo/api";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { authService } from "@noquitlingo/api";
import {
  useAudiobookPlayback,
  useAudiobookPlayerBarPlayback,
} from "../features/audiobook/useAudiobookPlayback";
import { AudiobookPlaybackChaptersSheet } from "../features/audiobook/screens/AudiobookPlaybackChaptersSheet";
import { retryAudiobookPlayback } from "../features/audiobook/audiobookPlayerActions";
import { audiobookPlaybackService } from "../services/AudiobookPlaybackService";

const MINI_PLAYER_SWIPE_HINT_KEY = "mini-player-swipe-hint-used";

function persistCurrentDownloadedEpisodeCover(
  episodeId: number,
  imageUrl: string,
) {
  const store = useDownloadStore.getState();
  const matchingDownloads = Object.values(store.downloads).filter(
    (download) => download.episode?.id === episodeId,
  );

  if (matchingDownloads.length === 0) {
    return;
  }

  if (matchingDownloads.length === 1) {
    if (matchingDownloads[0]?.episode.image_url?.trim() === imageUrl) {
      return;
    }
    store.updateDownloadEpisode(
      episodeId,
      { image_url: imageUrl },
      matchingDownloads[0]?.scopeId,
    );
    return;
  }

  void getActiveMobilePersistenceScope().then((scope) => {
    const scopedDownload = matchingDownloads.find(
      (download) => download.scopeId === scope.scopeId,
    );
    if (scopedDownload?.episode.image_url?.trim() === imageUrl) {
      return;
    }
    useDownloadStore
      .getState()
      .updateDownloadEpisode(episodeId, { image_url: imageUrl }, scope.scopeId);
  });
}

// Keep frequent native timing updates out of the artwork/navigation owner.
const PodcastMiniPlayerProgressRing = memo(
  function PodcastMiniPlayerProgressRing() {
    const positionMillis = usePodcastStore((state) => state.position);
    const durationMillis = usePodcastStore((state) => state.duration);
    return (
      <MiniPlayerProgressRing
        positionMillis={positionMillis}
        durationMillis={durationMillis}
      />
    );
  },
);

const AudiobookMiniPlayerProgressRing = memo(
  function AudiobookMiniPlayerProgressRing() {
    const playback = useAudiobookPlayback();
    return (
      <MiniPlayerProgressRing
        positionMillis={playback.audioPositionMillis}
        durationMillis={playback.audioDurationMillis}
      />
    );
  },
);

export default function PlayerBarContent() {
  const router = useRouter();
  const pathname = usePathname();
  const { t } = useI18n();
  const kind = useNormalPlaybackKind();
  const audiobookPlayback = useAudiobookPlayerBarPlayback();
  const segments = useSegments();
  const miniArtworkRef = useAnimatedRef<View>();
  const { returnTo, review_workspace } = useGlobalSearchParams<{
    review_workspace?: string | string[];
    returnTo?: string | string[];
  }>();
  const coverReturn = usePlayerCoverTransition();
  const registerCoverTarget = coverReturn?.registerTarget;
  const prefetchHandoffActive = coverReturn?.handoff.active;
  const prefetchIdle = useRef<number | null>(null);
  const prefetchPlayerRef = useRef<(() => void) | null>(null);
  const [listFor, setListFor] = useState<string | null>(null);
  const closeList = useCallback(() => setListFor(null), []);
  const [miniPlayerCollapsed, setMiniPlayerCollapsed] = useState(false);
  const [hasUsedMiniPlayerSwipe, setHasUsedMiniPlayerSwipe] = useState(
    () => mobileStorage.getItem(MINI_PLAYER_SWIPE_HINT_KEY) === "true",
  );
  const handleCollapsedChange = useCallback(
    (collapsed: boolean) => {
      setMiniPlayerCollapsed(collapsed);
      // Motion publishes a changed mode only after the gesture has settled.
      if (collapsed && !hasUsedMiniPlayerSwipe) {
        mobileStorage.setItem(MINI_PLAYER_SWIPE_HINT_KEY, "true");
        setHasUsedMiniPlayerSwipe(true);
      }
    },
    [hasUsedMiniPlayerSwipe],
  );
  const [dismissedEpisodeId, setDismissedEpisodeId] = useState<number | null>(
    null,
  );
  const closeRequestRef = useRef(0);
  const isMountedRef = useRef(true);
  const presentedPodcastEpisode = useRef<number | null>(null);
  const currentEpisode = usePodcastStore((state) =>
    kind === "podcast" ? state.currentEpisode : null,
  );
  const edgeArtwork = useCurrentPodcastArtworkEdgeSource(currentEpisode?.id);
  const podcastPlaying = usePodcastStore(selectIsPlaying);
  const podcastDuration = usePodcastStore((state) => state.duration);
  const podcastBuffering = usePodcastStore((state) => state.isBuffering);
  const podcastError = usePodcastStore((state) => state.playbackError);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Hide on player screen and auth screens
  const isHidden = shouldHideGlobalPlayerBar(pathname, review_workspace);
  const isDismissed = currentEpisode?.id === dismissedEpisodeId;
  // Prepare the hidden cover at the return route offset before Back begins.
  const isFullPodcastPlayer = pathname.startsWith("/podcast/player");
  const isFullAudiobookPlayer = pathname.startsWith("/audiobook/listen/");
  const playerBarPath = isFullPodcastPlayer
    ? getPodcastPlayerCollapseFallback(returnTo)
    : isFullAudiobookPlayer
      ? getAudiobookPlayerCollapseFallback(returnTo)
      : pathname;
  const [playerBarPathname = playerBarPath] = playerBarPath.split(/[?#]/, 1);
  const isTabScreen = isTabNavigatorPath(
    playerBarPathname,
    isFullPodcastPlayer || isFullAudiobookPlayer ? [] : segments,
  );
  const { insets, bottomOffset, tabBottom } =
    useMobileOverlayLayout(isTabScreen);
  const currentEpisodeId = currentEpisode?.id;
  const audiobookId =
    kind === "audiobook" &&
    audiobookPlayback.currentTrackId &&
    audiobookPlayback.currentTrackTitle
      ? audiobookPlayback.activeBookId
      : null;
  const mediaKey = audiobookId
    ? audiobookPlayerKey(audiobookId)
    : currentEpisodeId != null
      ? podcastPlayerKey(currentEpisodeId)
      : null;

  useEffect(() => {
    closeList();
  }, [closeList, isHidden, mediaKey]);

  // The full player already owns visible startup feedback. Do not mount the
  // heavy hidden mini-player before first audio. Once presented, keep its live
  // artwork mounted through hiding/rebuffering; an early collapse mounts it now.
  const deferHiddenPodcastMount =
    isFullPodcastPlayer &&
    currentEpisodeId != null &&
    podcastBuffering &&
    !podcastPlaying &&
    !podcastError &&
    presentedPodcastEpisode.current !== currentEpisodeId;
  useEffect(() => {
    if (!currentEpisodeId || isDismissed) {
      presentedPodcastEpisode.current = null;
    } else if (!deferHiddenPodcastMount) {
      presentedPodcastEpisode.current = currentEpisodeId;
    }
  }, [currentEpisodeId, deferHiddenPodcastMount, isDismissed]);

  useEffect(() => {
    if (
      !registerCoverTarget ||
      !mediaKey ||
      isDismissed ||
      deferHiddenPodcastMount
    ) {
      return;
    }
    return registerCoverTarget({
      mediaKey,
      view: miniArtworkRef,
      visible: !isHidden,
      circular: false,
      cornerRadiusRatio: miniPlayerCollapsed
        ? insets.right === 0
          ? MINI_PLAYER_DOCKED_ARTWORK_RADIUS_RATIO
          : MINI_PLAYER_FOLDED_ARTWORK_RADIUS_RATIO
        : MINI_PLAYER_EXPANDED_EDGE_ARTWORK_RADIUS_RATIO,
      layoutKey: `${playerBarPath}:${bottomOffset}:${miniPlayerCollapsed}:${insets.left}:${insets.right}`,
    });
  }, [
    bottomOffset,
    deferHiddenPodcastMount,
    isDismissed,
    mediaKey,
    isHidden,
    insets.left,
    insets.right,
    miniPlayerCollapsed,
    playerBarPath,
    registerCoverTarget,
  ]);

  // Across root layouts, Expo preloads the whole podcast stack. Opening a feed
  // can then reuse that stack with the unopened player left underneath it.
  const isPodcastStack = segments[0] === "podcast";
  const prefetchPlayer = useCallback(() => {
    if (
      !isPodcastStack ||
      isHidden ||
      isDismissed ||
      !currentEpisodeId ||
      prefetchHandoffActive?.value
    )
      return;
    if (prefetchIdle.current !== null) cancelIdleCallback(prefetchIdle.current);
    const isRuntimeCurrent = authService.captureRuntimeGuard();
    // Native returns reveal their destination before the cover lands. The next
    // preloaded route must not compete with that flight, even if JS is idle.
    prefetchIdle.current = requestIdleCallback(
      () => {
        prefetchIdle.current = null;
        if (
          !isRuntimeCurrent() ||
          getNormalPlaybackKind() !== "podcast" ||
          usePodcastStore.getState().currentEpisode?.id !== currentEpisodeId ||
          prefetchHandoffActive?.value
        )
          return;
        router.prefetch(
          mobileRoutes.podcastPlayer(currentEpisodeId, pathname) as never,
        );
      },
      { timeout: 1000 },
    );
  }, [
    currentEpisodeId,
    isDismissed,
    isHidden,
    isPodcastStack,
    pathname,
    prefetchHandoffActive,
    router,
  ]);
  useEffect(() => {
    prefetchPlayerRef.current = prefetchPlayer;
    prefetchPlayer();
    return () => {
      prefetchPlayerRef.current = null;
      if (prefetchIdle.current !== null)
        cancelIdleCallback(prefetchIdle.current);
      prefetchIdle.current = null;
    };
  }, [prefetchPlayer]);
  const resumePrefetch = useCallback(() => {
    prefetchPlayerRef.current?.();
  }, []);
  useAnimatedReaction(
    () => prefetchHandoffActive?.value ?? false,
    (isActive, wasActive) => {
      if (wasActive && !isActive) scheduleOnRN(resumePrefetch);
    },
    [prefetchHandoffActive, resumePrefetch],
  );

  // Keep the same bar and its image mounted while a full player covers it.
  if (
    !mediaKey ||
    isDismissed ||
    deferHiddenPodcastMount ||
    (audiobookId && coverReturn?.openingAudiobook === audiobookId && !isHidden)
  ) {
    return null;
  }

  const title = audiobookId
    ? audiobookPlayback.currentTrackTitle!
    : currentEpisode!.title;
  const isPlaying = audiobookId
    ? audiobookPlayback.isAudioPlaying
    : podcastPlaying;
  const isBuffering = audiobookId
    ? audiobookPlayback.isAudioBuffering
    : podcastBuffering;
  const hasPlaybackError = audiobookId
    ? Boolean(audiobookPlayback.errorCode)
    : Boolean(podcastError);
  const insecureAudio =
    audiobookId && audiobookPlayback.errorCode === "insecure_audio_source";
  const canRetry = audiobookId
    ? !insecureAudio && Boolean(audiobookPlaybackService.getActiveBook())
    : (podcastError?.recoverable ?? false);
  const status = getPlaybackStatus({
    hasPlaybackError,
    isBuffering,
    hasPlaybackTiming: audiobookId
      ? audiobookPlayback.isAudioReady
      : podcastDuration > 1,
    isPlaying,
  });
  const shouldPauseOnToggle = !hasPlaybackError && (isPlaying || isBuffering);
  const isCurrent = () =>
    audiobookId
      ? getNormalPlaybackKind() === "audiobook" &&
        audiobookPlaybackService.getSnapshot().activeBookId === audiobookId &&
        audiobookPlaybackService.getSnapshot().currentTrackId ===
          audiobookPlayback.currentTrackId
      : getNormalPlaybackKind() === "podcast" &&
        usePodcastStore.getState().currentEpisode?.id === currentEpisodeId;

  const openPlayer = () => {
    if (!isCurrent()) return;
    const navigate = () =>
      router.push(
        (audiobookId
          ? mobileRoutes.audiobookNowPlaying(audiobookId, pathname)
          : mobileRoutes.podcastPlayer(currentEpisode!.id, pathname)) as never,
      );
    if (coverReturn) coverReturn.openFullPlayer(mediaKey, navigate);
    else navigate();
  };

  const togglePlay = () => {
    if (!isCurrent()) return;
    if (hasPlaybackError) {
      if (!canRetry) return;
      if (audiobookId) retryAudiobookPlayback(t("player:errors.playAudio"));
      else void audioService.resume();
      return;
    }
    const playback = audiobookId ? audiobookPlaybackService : audioService;
    if (shouldPauseOnToggle) void playback.pause();
    else void playback.resume();
  };

  const handleSelectCurrentListItem = async (
    item: PodcastCurrentListItem,
    list: PodcastCurrentListResponse,
  ) => {
    if (!isCurrent() || item.episode.id === currentEpisodeId) return;
    await playPodcastCurrentListItem(audioService, item, list);
  };

  const closePlayer = () => {
    if (!isCurrent()) return;
    closeList();
    if (audiobookId) {
      void audiobookPlaybackService.stop();
      return;
    }
    const closingEpisode = currentEpisode!;
    const closeRequest = ++closeRequestRef.current;
    const imageUrl = closingEpisode.image_url?.trim();
    if (imageUrl) {
      persistCurrentDownloadedEpisodeCover(closingEpisode.id, imageUrl);
    }

    // Hide the bar before resetting the store and waking unrelated subscribers.
    setDismissedEpisodeId(closingEpisode.id);
    void audioService.unload();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (closeRequestRef.current !== closeRequest) return;
        const store = usePodcastStore.getState();
        if (store.currentEpisode === closingEpisode) {
          store.reset();
        }
        if (isMountedRef.current) setDismissedEpisodeId(null);
      });
    });
  };

  const listVisible = listFor === mediaKey && !isHidden;
  return (
    <>
      <PlayerBarView
        title={title}
        hidden={isHidden}
        artworkRef={miniArtworkRef}
        onArtworkLayout={coverReturn?.refreshMiniTarget}
        handoff={
          coverReturn?.mediaKey === mediaKey ? coverReturn.handoff : undefined
        }
        artwork={
          currentEpisode ? (
            <CurrentPodcastArtworkImage
              episode={currentEpisode}
              style={miniArtworkStyle}
              fallbackIconSize={16}
              testID="mini-player-artwork"
            />
          ) : undefined
        }
        artworkSource={
          audiobookId && audiobookPlayback.artworkUrl
            ? { uri: audiobookPlayback.artworkUrl }
            : undefined
        }
        scrollEdgeRoute={pathname}
        edgeArtwork={edgeArtwork}
        progressRing={
          audiobookId ? (
            <AudiobookMiniPlayerProgressRing />
          ) : (
            <PodcastMiniPlayerProgressRing />
          )
        }
        durationSeconds={
          audiobookId
            ? audiobookPlayback.audioDurationMillis / 1000
            : currentEpisode?.duration_seconds
        }
        isPlaying={status === "playing"}
        isLoading={status === "loading"}
        hasPlaybackError={hasPlaybackError}
        canRetryPlaybackError={canRetry}
        shouldPauseOnToggle={shouldPauseOnToggle}
        bottomOffset={bottomOffset}
        tabBottom={tabBottom}
        sideInsets={insets}
        collapsed={miniPlayerCollapsed}
        onCollapsedChange={handleCollapsedChange}
        showSwipeHint={!hasUsedMiniPlayerSwipe}
        onPress={openPlayer}
        onTogglePlay={togglePlay}
        onOpenCurrentList={() => {
          if (isCurrent()) setListFor(mediaKey);
        }}
        onClose={closePlayer}
        openPlayerLabel={
          audiobookId
            ? t("content:audiobook.openBookA11y", {
                title: audiobookPlayback.bookTitle || title,
              })
            : undefined
        }
        pauseLabel={
          audiobookId ? t("content:audiobook.pauseAudiobook") : undefined
        }
        resumeLabel={
          audiobookId ? t("content:audiobook.playAudiobook") : undefined
        }
        retryLabel={
          audiobookId ? t("content:audiobook.tryAudioAgain") : undefined
        }
        errorLabel={
          insecureAudio
            ? t("content:audiobook.insecureAudio")
            : audiobookId &&
                audiobookPlayback.errorCode === "next_chapter_offline"
              ? t("content:audiobook.nextChapterOffline")
              : undefined
        }
        listLabel={audiobookId ? t("content:audiobook.chapters") : undefined}
        closeLabel={audiobookId ? t("common:actions.close") : undefined}
      />
      {currentEpisode ? (
        <PodcastCurrentListModal
          visible={listVisible}
          currentEpisodeId={currentEpisode.id}
          onClose={closeList}
          onSelectItem={handleSelectCurrentListItem}
        />
      ) : audiobookId && listVisible ? (
        <AudiobookPlaybackChaptersSheet
          bookId={audiobookId}
          onDismiss={closeList}
          onRemoved={closeList}
        />
      ) : null}
    </>
  );
}

const miniArtworkStyle = { width: 40, height: 40 };
