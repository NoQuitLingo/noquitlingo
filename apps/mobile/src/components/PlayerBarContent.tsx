import {
  useRouter,
  usePathname,
  useSegments,
  useGlobalSearchParams,
} from "expo-router";
import { useAnimatedReaction, useAnimatedRef } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getPlayerBarBottomOffset } from "../navigation/tabBarStyle";
import {
  usePodcastStore,
  selectCurrentEpisode,
  selectIsPlaying,
  useDownloadStore,
} from "@lumoralingo/store";
import { audioService } from "../services/AudioService";
import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import { mobileStorage } from "../lib/mmkvStorage";
import {
  isTabNavigatorPath,
  getPodcastPlayerCollapseFallback,
  mobileRoutes,
  shouldHideGlobalPlayerBar,
} from "../navigation/routes";
import {
  getPodcastPlayerStatusLabel,
  shouldPausePodcastPlayerOnToggle,
} from "../features/podcast/playerControls";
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
import { usePodcastCoverReturn } from "../features/podcast/PodcastCoverReturnTransition";
import {
  PodcastCurrentListModal,
  playPodcastCurrentListItem,
} from "../features/podcast/PodcastCurrentListModal";
import type {
  PodcastCurrentListItem,
  PodcastCurrentListResponse,
} from "@lumoralingo/api";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { authService } from "@lumoralingo/api";
import { useAudiobookPlayback } from "../features/audiobook/useAudiobookPlayback";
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

export default function PlayerBarContent() {
  const router = useRouter();
  const pathname = usePathname();
  const { t } = useI18n();
  const audiobookPlayback = useAudiobookPlayback();
  const segments = useSegments();
  const miniArtworkRef = useAnimatedRef<View>();
  const { returnTo, review_workspace } = useGlobalSearchParams<{
    review_workspace?: string | string[];
    returnTo?: string | string[];
  }>();
  const coverReturn = usePodcastCoverReturn();
  const registerCoverTarget = coverReturn?.registerTarget;
  const prefetchHandoffActive = coverReturn?.handoff.active;
  const prefetchIdle = useRef<number | null>(null);
  const prefetchPlayerRef = useRef<(() => void) | null>(null);
  const [currentListOpen, setCurrentListOpen] = useState(false);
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
  const currentEpisode = usePodcastStore(selectCurrentEpisode);
  const edgeArtwork = useCurrentPodcastArtworkEdgeSource(currentEpisode?.id);
  const isPlaying = usePodcastStore(selectIsPlaying);
  const playbackDuration = usePodcastStore((state) => state.duration);
  const isBuffering = usePodcastStore((state) => state.isBuffering);
  const playbackError = usePodcastStore((state) => state.playbackError);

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
  const playerBarPath = isFullPodcastPlayer
    ? getPodcastPlayerCollapseFallback(returnTo)
    : pathname;
  const isTabScreen = isTabNavigatorPath(
    playerBarPath,
    isFullPodcastPlayer ? [] : segments,
  );
  const insets = useSafeAreaInsets();
  const bottomOffset = getPlayerBarBottomOffset(insets.bottom, isTabScreen);
  const currentEpisodeId = currentEpisode?.id;
  const hasActiveAudiobook = Boolean(
    audiobookPlayback.activeBookId &&
    audiobookPlayback.currentTrackId &&
    audiobookPlayback.currentTrackTitle,
  );

  // The full player already owns visible startup feedback. Do not mount the
  // heavy hidden mini-player before first audio. Once presented, keep its live
  // artwork mounted through hiding/rebuffering; an early collapse mounts it now.
  const deferHiddenPodcastMount =
    isFullPodcastPlayer &&
    isBuffering &&
    !isPlaying &&
    !playbackError &&
    presentedPodcastEpisode.current !== currentEpisodeId;
  useEffect(() => {
    if (!currentEpisodeId || isDismissed || hasActiveAudiobook) {
      presentedPodcastEpisode.current = null;
    } else if (!deferHiddenPodcastMount) {
      presentedPodcastEpisode.current = currentEpisodeId;
    }
  }, [
    currentEpisodeId,
    deferHiddenPodcastMount,
    hasActiveAudiobook,
    isDismissed,
  ]);

  useEffect(() => {
    if (
      !registerCoverTarget ||
      !currentEpisodeId ||
      hasActiveAudiobook ||
      isDismissed ||
      deferHiddenPodcastMount
    ) {
      return;
    }
    return registerCoverTarget({
      episodeId: currentEpisodeId,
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
    currentEpisodeId,
    deferHiddenPodcastMount,
    hasActiveAudiobook,
    isDismissed,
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
      hasActiveAudiobook ||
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
    hasActiveAudiobook,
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

  // Route changes only hide the overlay; keep its image view alive so going
  // back does not reset the already-displayed cover to its placeholder.
  if (
    audiobookPlayback.activeBookId &&
    audiobookPlayback.currentTrackId &&
    audiobookPlayback.currentTrackTitle
  ) {
    const shouldPause =
      audiobookPlayback.isAudioPlaying || audiobookPlayback.isAudioBuffering;
    return (
      <PlayerBarView
        title={audiobookPlayback.currentTrackTitle}
        hidden={isHidden}
        artworkSource={
          audiobookPlayback.artworkUrl
            ? { uri: audiobookPlayback.artworkUrl }
            : undefined
        }
        progressRing={
          <MiniPlayerProgressRing
            positionMillis={audiobookPlayback.audioPositionMillis}
            durationMillis={audiobookPlayback.audioDurationMillis}
          />
        }
        durationSeconds={audiobookPlayback.audioDurationMillis / 1000}
        isPlaying={audiobookPlayback.isAudioPlaying}
        isLoading={audiobookPlayback.isAudioBuffering}
        hasPlaybackError={Boolean(audiobookPlayback.errorCode)}
        canRetryPlaybackError
        shouldPauseOnToggle={shouldPause}
        bottomOffset={bottomOffset}
        collapsed={miniPlayerCollapsed}
        onCollapsedChange={handleCollapsedChange}
        showSwipeHint={!hasUsedMiniPlayerSwipe}
        onPress={() =>
          router.push(
            mobileRoutes.audiobookNowPlaying(
              audiobookPlayback.activeBookId!,
            ) as never,
          )
        }
        onTogglePlay={() => {
          if (shouldPause) void audiobookPlaybackService.pause();
          else void audiobookPlaybackService.resume();
        }}
        onClose={() => void audiobookPlaybackService.stop()}
        openPlayerLabel={t("content:audiobook.openBookA11y", {
          title:
            audiobookPlayback.bookTitle || audiobookPlayback.currentTrackTitle,
        })}
        pauseLabel={t("content:audiobook.pauseAudiobook")}
        resumeLabel={t("content:audiobook.playAudiobook")}
        closeLabel={t("common:actions.close")}
      />
    );
  }

  if (!currentEpisode || isDismissed || deferHiddenPodcastMount) return null;

  const shouldPauseOnToggle = shouldPausePodcastPlayerOnToggle({
    isCurrentEpisode: true,
    isBuffering,
    isPlaying,
  });

  const handlePress = () => {
    const navigate = () =>
      router.push(
        mobileRoutes.podcastPlayer(currentEpisode.id, pathname) as never,
      );
    if (coverReturn) coverReturn.openFullPlayer(currentEpisode.id, navigate);
    else navigate();
  };

  const togglePlay = () => {
    if (playbackError && !playbackError.recoverable) {
      return;
    }
    if (shouldPauseOnToggle) {
      void audioService.pause();
    } else {
      void audioService.resume();
    }
  };

  const handleSelectCurrentListItem = async (
    item: PodcastCurrentListItem,
    list: PodcastCurrentListResponse,
  ) => {
    if (item.episode.id === currentEpisode.id) return;
    await playPodcastCurrentListItem(audioService, item, list);
  };

  const closePlayer = () => {
    const closingEpisode = currentEpisode;
    const closeRequest = ++closeRequestRef.current;
    const imageUrl = closingEpisode.image_url?.trim();
    if (imageUrl) {
      persistCurrentDownloadedEpisodeCover(closingEpisode.id, imageUrl);
    }

    // Remove the mini-player in its own lightweight commit. Resetting the
    // shared playback store wakes every subscriber, so doing both in one
    // event can delay the visibly closed frame behind unrelated route work.
    setDismissedEpisodeId(closingEpisode.id);
    void audioService.unload();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (closeRequestRef.current !== closeRequest) return;
        const store = usePodcastStore.getState();
        if (store.currentEpisode === closingEpisode) {
          store.reset();
        }
        if (isMountedRef.current) {
          setDismissedEpisodeId(null);
        }
      });
    });
  };

  const playerStatusLabel = getPodcastPlayerStatusLabel({
    hasPlaybackError: Boolean(playbackError),
    isEpisodeLoading: false,
    isBuffering,
    hasPlaybackTiming: playbackDuration > 1,
    isPlaying,
  });
  const isLoading = playerStatusLabel === "loading";

  return (
    <>
      <PlayerBarView
        title={currentEpisode.title}
        hidden={isHidden}
        artworkRef={miniArtworkRef}
        onArtworkLayout={coverReturn?.refreshMiniTarget}
        handoff={
          coverReturn?.episodeId === currentEpisode.id
            ? coverReturn.handoff
            : undefined
        }
        artwork={
          <CurrentPodcastArtworkImage
            episode={currentEpisode}
            style={{ width: 40, height: 40 }}
            fallbackIconSize={16}
            testID="mini-player-artwork"
          />
        }
        edgeDocking
        scrollEdgeRoute={pathname}
        edgeArtwork={edgeArtwork}
        progressRing={<PodcastMiniPlayerProgressRing />}
        durationSeconds={currentEpisode.duration_seconds}
        isPlaying={isPlaying}
        isLoading={isLoading}
        hasPlaybackError={Boolean(playbackError)}
        canRetryPlaybackError={playbackError?.recoverable ?? false}
        shouldPauseOnToggle={shouldPauseOnToggle}
        bottomOffset={bottomOffset}
        collapsed={miniPlayerCollapsed}
        onCollapsedChange={handleCollapsedChange}
        showSwipeHint={!hasUsedMiniPlayerSwipe}
        onPress={handlePress}
        onTogglePlay={togglePlay}
        onOpenCurrentList={() => setCurrentListOpen(true)}
        onClose={closePlayer}
      />
      <PodcastCurrentListModal
        visible={currentListOpen && !isHidden}
        currentEpisodeId={currentEpisode.id}
        onClose={() => setCurrentListOpen(false)}
        onSelectItem={handleSelectCurrentListItem}
      />
    </>
  );
}
