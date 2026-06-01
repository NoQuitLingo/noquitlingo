import { Text, View } from "react-native";

import {
  PodcastHomeActiveDownloadRow,
  PodcastHomeContinueRail,
  PodcastHomeDownloadedEpisodeRow,
  PodcastHomeEmptyState,
  PodcastHomeFavoriteEpisodeRow,
  PodcastHomePlaylistRow,
  type PodcastHomeContinueItem,
} from "../../features/podcast/PodcastHomeSurfaces";
import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Patterns/Mobile/Podcast Home Surfaces",
};

export default meta;

const noop = () => {};
const localArtworkDataUri =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l7T7NwAAAABJRU5ErkJggg==";

const continueItems: PodcastHomeContinueItem[] = [
  {
    id: "continue-connected-speech",
    title: "How to Notice Connected Speech",
    feedTitle: "Slow English Lab",
    artworkUris: [localArtworkDataUri],
    progressPercent: 36,
    remainingLabel: "08:14 left",
  },
  {
    id: "continue-interview",
    title: "A Short Interview About Daily Routines",
    feedTitle: "Everyday Conversations",
    artworkUris: [localArtworkDataUri],
    progressPercent: 72,
    remainingLabel: "03:20 left",
  },
  {
    id: "continue-complete",
    title: "Finished Listening Drill",
    feedTitle: "Pronunciation Notes",
    artworkUris: [localArtworkDataUri],
    progressPercent: 100,
    remainingLabel: "Completed",
  },
];

export const ContinueListeningRail = {
  render: () => (
    <SurfaceCard variant="default" className="p-4">
      <PodcastHomeContinueRail items={continueItems} onPressItem={noop} />
    </SurfaceCard>
  ),
};

export const ActiveDownloadRows = {
  render: () => (
    <View className="gap-3">
      <SurfaceCard variant="default" className="gap-2 p-4">
        <Text className="text-text-primary text-base font-bold">Active downloads</Text>
        <PodcastHomeActiveDownloadRow
          title="Downloading: Connected Speech Practice"
          progress={0.64}
          status="downloading"
          onCancel={noop}
        />
        <PodcastHomeActiveDownloadRow
          title="Network Interrupted During Interview Episode"
          progress={0.28}
          status="error"
          errorMessage="Connection lost. Retry when online."
          onRetry={noop}
          onCancel={noop}
        />
      </SurfaceCard>

      <SurfaceCard variant="subtle" className="gap-2 p-4">
        <Text className="text-text-primary text-base font-bold">Downloaded episode row</Text>
        <PodcastHomeDownloadedEpisodeRow
          title="Completed Offline Listening Drill"
          metadata="24 MB • 12m"
          artworkUris={[localArtworkDataUri]}
          isFinished
          isFavorite
          onPress={noop}
          onToggleFavorite={noop}
          onAddToPlaylist={noop}
          onOpenIntensive={noop}
          onDelete={noop}
        />
      </SurfaceCard>
    </View>
  ),
};

export const FavoriteEpisodeRows = {
  render: () => (
    <SurfaceCard variant="default" className="gap-2 p-4">
      <Text className="text-text-primary text-base font-bold">Favorites</Text>
      <PodcastHomeFavoriteEpisodeRow
        title="Favorite Episode Available Online"
        feedTitle="English Field Notes"
        artworkUris={[localArtworkDataUri]}
        onPress={noop}
        onRemoveFavorite={noop}
        onAddToPlaylist={noop}
        onOpenIntensive={noop}
        onToggleDownload={noop}
      />
      <PodcastHomeFavoriteEpisodeRow
        title="Favorite Episode Already Saved For Offline Review"
        feedTitle="Slow English Lab"
        artworkUris={[localArtworkDataUri]}
        isOffline
        onPress={noop}
        onRemoveFavorite={noop}
        onAddToPlaylist={noop}
        onOpenIntensive={noop}
        onToggleDownload={noop}
      />
    </SurfaceCard>
  ),
};

export const PlaylistRow = {
  render: () => (
    <SurfaceCard variant="default" className="gap-2 p-4">
      <Text className="text-text-primary text-base font-bold">Playlist</Text>
      <PodcastHomePlaylistRow
        name="Commute Listening Practice"
        episodeCount={8}
        onPress={noop}
        onDelete={noop}
      />
    </SurfaceCard>
  ),
};

export const EmptyStates = {
  render: () => (
    <View className="gap-4">
      <PodcastHomeEmptyState kind="library" onAction={noop} />
      <PodcastHomeEmptyState kind="search" />
      <PodcastHomeEmptyState kind="downloads" />
      <PodcastHomeEmptyState kind="playlists" />
    </View>
  ),
};
