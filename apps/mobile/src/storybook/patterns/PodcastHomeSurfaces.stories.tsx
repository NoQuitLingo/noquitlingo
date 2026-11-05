import { Text, TouchableOpacity, View } from "react-native";
import { ChevronDown } from "lucide-react-native";
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";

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
import { useMobileTheme } from "../../theme/mobileThemeContext";

const meta = {
  title: "Patterns/Mobile/Podcast Home Surfaces",
};

export default meta;

const noop = () => {};
const localArtworkDataUri =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l7T7NwAAAABJRU5ErkJggg==";

const favoriteGroups = [
  {
    id: 1,
    title: "Clear Speech Lab",
    count: 4,
    collapsed: false,
    episodes: [
      "Weak forms inside everyday questions",
      "Shadowing consonant linking",
    ],
  },
  {
    id: 2,
    title: "WorkLife English",
    count: 3,
    collapsed: true,
    episodes: ["Collapsed hidden row"],
  },
];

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
        <Text className="text-text-primary text-base font-bold">
          Active downloads
        </Text>
        <PodcastHomeActiveDownloadRow
          title="Downloading: Connected Speech Practice"
          progress={0.64}
          status="downloading"
          onRetry={noop}
          onCancel={noop}
        />
        <PodcastHomeActiveDownloadRow
          title="Network Interrupted During Interview Episode"
          progress={0.28}
          status="error"
          onRetry={noop}
          onCancel={noop}
        />
      </SurfaceCard>

      <SurfaceCard variant="subtle" className="gap-2 p-4">
        <Text className="text-text-primary text-base font-bold">
          Downloaded episode row
        </Text>
        <PodcastHomeDownloadedEpisodeRow
          title="Completed Offline Listening Drill"
          metadata="24 MB • 12m"
          artworkUris={[localArtworkDataUri]}
          isFinished
          isFavorite
          transcriptStatus="completed"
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
    <View className="bg-surface-canvas p-4">
      <Text className="mb-2 text-text-primary text-base font-bold">
        Favorites
      </Text>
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
        title="Favorite With Transcript Saved For Offline Review"
        feedTitle="Slow English Lab"
        artworkUris={[localArtworkDataUri]}
        isCurrent
        isCurrentAndPlaying
        isOffline
        transcriptStatus="completed"
        onPress={noop}
        onRemoveFavorite={noop}
        onAddToPlaylist={noop}
        onOpenIntensive={noop}
        onToggleDownload={noop}
      />
      <PodcastHomeFavoriteEpisodeRow
        title="Preparing a favorite download"
        feedTitle="Clear Speech Lab"
        downloadStatus="pending"
        onToggleDownload={noop}
      />
      <PodcastHomeFavoriteEpisodeRow
        title="Downloading a favorite episode"
        feedTitle="Clear Speech Lab"
        downloadStatus="downloading"
        downloadProgress={0.42}
        onToggleDownload={noop}
      />
      <PodcastHomeFavoriteEpisodeRow
        title="A favorite download ready to retry"
        feedTitle="Clear Speech Lab"
        downloadStatus="error"
        onToggleDownload={noop}
      />
    </View>
  ),
};

function FavoriteChannelGroupsStory() {
  const { colors, nativeWindFallbacks } = useMobileTheme();

  return (
    <SurfaceCard variant="default" className="gap-3 p-4">
      <Text className="text-text-primary text-base font-bold">
        Grouped favorites
      </Text>
      {favoriteGroups.map((group) => (
        <View key={group.id} className="gap-2">
          <TouchableOpacity
            className="flex-row items-center justify-between rounded-xl border border-border-default bg-surface-card px-4 py-3"
            style={nativeWindFallbacks.borderDefault}
            accessibilityRole="button"
            accessibilityState={{ expanded: !group.collapsed }}
          >
            <View className="min-w-0 flex-1 flex-row items-center gap-2">
              {group.collapsed ? (
                <ForwardChevronIcon size={16} color={colors.text.secondary} />
              ) : (
                <ChevronDown size={16} color={colors.text.secondary} />
              )}
              <Text
                className="text-text-primary flex-shrink text-sm font-bold"
                numberOfLines={1}
              >
                {group.title}
              </Text>
            </View>
            <Text className="text-text-muted text-xs">
              {group.count} favorites
            </Text>
          </TouchableOpacity>
          {!group.collapsed
            ? group.episodes.map((title) => (
                <View
                  key={title}
                  className="rounded-xl border border-border-default bg-surface-raised px-4 py-3"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <Text
                    className="text-text-secondary text-sm"
                    numberOfLines={1}
                  >
                    {title}
                  </Text>
                </View>
              ))
            : null}
        </View>
      ))}
    </SurfaceCard>
  );
}

export const FavoriteChannelGroups = {
  render: () => <FavoriteChannelGroupsStory />,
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
