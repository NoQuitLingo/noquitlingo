import type { ReactNode } from "react";
import { Text, View } from "react-native";

import { PodcastPlaylistListSurface } from "../../features/podcast/PodcastPlaylistList";
import { SurfaceCard } from "../../components/ui";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";

const meta = {
  title: "Patterns/Mobile/Podcast Playlists",
};

export default meta;

const noop = () => {};

const playlists: PodcastPlaylist[] = [
  {
    id: "daily-shadowing",
    name: "Daily Shadowing",
    createdAt: "2026-06-01T09:00:00Z",
    updatedAt: "2026-06-02T09:00:00Z",
    items: [
      { episodeId: 501, addedAt: "2026-06-01T09:00:00Z" },
      { episodeId: 502, addedAt: "2026-06-01T09:05:00Z" },
      { episodeId: 503, addedAt: "2026-06-01T09:10:00Z" },
    ],
  },
  {
    id: "review-later",
    name: "Review Later",
    createdAt: "2026-06-01T10:00:00Z",
    updatedAt: "2026-06-01T10:00:00Z",
    items: [],
  },
  {
    id: "long-title",
    name: "A very long playlist name that should truncate before it collides with actions",
    createdAt: "2026-06-01T11:00:00Z",
    updatedAt: "2026-06-01T11:00:00Z",
    items: [{ episodeId: 601, addedAt: "2026-06-01T11:00:00Z" }],
  },
];

function StoryFrame({ children }: { children: ReactNode }) {
  return <View className="h-96 bg-surface-canvas p-4">{children}</View>;
}

export const Populated = {
  render: () => (
    <StoryFrame>
      <PodcastPlaylistListSurface
        playlists={playlists}
        onOpenPlaylist={noop}
        onPlayFromTop={noop}
      />
    </StoryFrame>
  ),
};

export const Empty = {
  render: () => (
    <StoryFrame>
      <PodcastPlaylistListSurface
        playlists={[]}
        onOpenPlaylist={noop}
        onPlayFromTop={noop}
      />
    </StoryFrame>
  ),
};

export const DeleteEnabled = {
  render: () => (
    <StoryFrame>
      <PodcastPlaylistListSurface
        playlists={playlists}
        onOpenPlaylist={noop}
        onPlayFromTop={noop}
        onDeletePlaylist={noop}
      />
    </StoryFrame>
  ),
};

export const PlayLoadingDisabled = {
  render: () => (
    <StoryFrame>
      <SurfaceCard variant="default" className="mb-3 gap-1 p-4">
        <Text className="text-text-primary text-base font-bold">Play from top</Text>
        <Text className="text-text-muted text-xs">
          One playlist is starting playback; other play buttons stay disabled.
        </Text>
      </SurfaceCard>
      <PodcastPlaylistListSurface
        playlists={playlists}
        playingPlaylistId="daily-shadowing"
        onOpenPlaylist={noop}
        onPlayFromTop={noop}
        onDeletePlaylist={noop}
      />
    </StoryFrame>
  ),
};
