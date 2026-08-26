import { useRouter, usePathname, useSegments } from "expo-router";
import {
  usePodcastStore,
  selectCurrentEpisode,
  selectIsPlaying,
  useDownloadStore,
} from "@lumoralingo/store";
import { audioService } from "../services/AudioService";
import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import {
  isTabNavigatorPath,
  mobileRoutes,
  shouldHideGlobalPlayerBar,
} from "../navigation/routes";
import {
  getPodcastPlayerStatusLabel,
  shouldPausePodcastPlayerOnToggle,
} from "../features/podcast/playerControls";
import { PlayerBarView } from "./PlayerBarView";
import {
  PodcastCurrentListModal,
  playPodcastCurrentListItem,
} from "../features/podcast/PodcastCurrentListModal";
import type {
  PodcastCurrentListItem,
  PodcastCurrentListResponse,
} from "@lumoralingo/api";
import { useEffect, useRef, useState } from "react";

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

export default function PlayerBar() {
  const router = useRouter();
  const pathname = usePathname();
  const segments = useSegments();
  const [currentListOpen, setCurrentListOpen] = useState(false);
  const [dismissedEpisodeId, setDismissedEpisodeId] = useState<number | null>(
    null,
  );
  const closeRequestRef = useRef(0);
  const isMountedRef = useRef(true);
  const currentEpisode = usePodcastStore(selectCurrentEpisode);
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
  const isHidden = shouldHideGlobalPlayerBar(pathname);
  const isDismissed = currentEpisode?.id === dismissedEpisodeId;

  if (!currentEpisode || isHidden || isDismissed) return null;

  const shouldPauseOnToggle = shouldPausePodcastPlayerOnToggle({
    isCurrentEpisode: true,
    isBuffering,
    isPlaying,
  });

  const handlePress = () => {
    router.push(
      mobileRoutes.podcastPlayer(currentEpisode.id, pathname) as never,
    );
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

  const isTabScreen = isTabNavigatorPath(pathname, segments);

  const bottomOffset = isTabScreen ? 72 : 24;
  const playerStatusLabel = getPodcastPlayerStatusLabel({
    hasPlaybackError: Boolean(playbackError),
    isEpisodeLoading: false,
    isBuffering,
    hasPlaybackTiming: playbackDuration > 1,
    isPlaying,
  });
  const isLoading = playerStatusLabel === "LOADING";

  return (
    <>
      <PlayerBarView
        title={currentEpisode.title}
        artworkSource={
          currentEpisode.image_url
            ? { uri: currentEpisode.image_url }
            : undefined
        }
        durationSeconds={currentEpisode.duration_seconds}
        isPlaying={isPlaying}
        isLoading={isLoading}
        hasPlaybackError={Boolean(playbackError)}
        canRetryPlaybackError={playbackError?.recoverable ?? false}
        shouldPauseOnToggle={shouldPauseOnToggle}
        bottomOffset={bottomOffset}
        onPress={handlePress}
        onTogglePlay={togglePlay}
        onOpenCurrentList={() => setCurrentListOpen(true)}
        onClose={closePlayer}
      />
      <PodcastCurrentListModal
        visible={currentListOpen}
        currentEpisodeId={currentEpisode.id}
        onClose={() => setCurrentListOpen(false)}
        onSelectItem={handleSelectCurrentListItem}
      />
    </>
  );
}
