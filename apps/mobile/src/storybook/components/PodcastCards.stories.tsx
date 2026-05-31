import { View } from "react-native";
import type { ItunesSearchResult, PodcastFeed } from "@lumoralingo/api";

import { PodcastArtworkImage } from "../../features/podcast/PodcastArtworkImage";
import {
  LibraryFeedCard,
  PodcastDiscoveryCard,
} from "../../features/podcast/PodcastCards";
import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Components/Mobile/Podcast Cards",
};

export default meta;

const searchResult: ItunesSearchResult = {
  itunes_id: 1001,
  title: "Slow English Lab",
  author: "Lumora Radio",
  genre: "Education",
  episode_count: 88,
  is_subscribed: false,
  artwork_url: "https://picsum.photos/seed/lumora-podcast-a/240/240",
};

const feed: PodcastFeed & { is_subscribed?: boolean } = {
  id: 7,
  title: "Learning English Conversations",
  description: "Short conversations for intensive listening.",
  author: "Lumora Radio",
  image_url: "https://picsum.photos/seed/lumora-podcast-b/240/240",
  rss_url: "https://example.com/feed.xml",
  episode_count: 128,
  category: "Learning",
  is_subscribed: true,
};

const fallbackFeed: PodcastFeed = {
  id: 8,
  title: "No Artwork Feed With A Long Title",
  author: "Fallback Studio",
  rss_url: "https://example.com/fallback.xml",
  episode_count: 12,
};

export const ArtworkStates = {
  render: () => (
    <SurfaceCard variant="default" className="gap-4">
      <View className="flex-row gap-4">
        <PodcastArtworkImage
          uri={feed.image_url}
          className="h-24 w-24 rounded-2xl border border-border-default"
        />
        <PodcastArtworkImage
          className="h-24 w-24 rounded-2xl border border-border-default"
          fallbackIconSize={32}
        />
      </View>
    </SurfaceCard>
  ),
};

export const DiscoveryAndLibraryCards = {
  render: () => (
    <View className="gap-4">
      <View className="flex-row flex-wrap gap-3">
        <PodcastDiscoveryCard item={searchResult} width={150} onPress={() => {}} />
        <PodcastDiscoveryCard item={feed} width={150} onPress={() => {}} />
      </View>
      <View className="flex-row flex-wrap gap-3">
        <LibraryFeedCard item={feed} width={150} onPress={() => {}} />
        <LibraryFeedCard item={fallbackFeed} width={150} onPress={() => {}} />
      </View>
    </View>
  ),
};
