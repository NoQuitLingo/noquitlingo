import { useState, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { PodcastPlaylistListSurface } from "../../features/podcast/PodcastPlaylistList";
import { PodcastPlaylistCard } from "../../features/podcast/PodcastPlaylistCard";
import { SurfaceCard } from "../../components/ui";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { defaultMobileTheme } from "../../theme/mobileTheme";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const meta = {
  title: "Patterns/Mobile/Podcast Playlists",
  parameters: { layout: "fullscreen" },
};

export default meta;

const noop = () => {};

// Local artwork keeps the cover variants independent of publisher availability.
const artworkColors = defaultMobileTheme.colors;
const artwork = [
  ["DAILY", artworkColors.status.info],
  ["STORIES", artworkColors.status.success],
  ["TALK", artworkColors.status.warning],
].map(
  ([title, color]) =>
    `data:image/svg+xml;utf8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160"><rect width="160" height="160" fill="${color}"/><circle cx="80" cy="66" r="34" fill="none" stroke="${artworkColors.text.primary}" stroke-width="6"/><path d="M64 52v28m16-38v48m16-38v28" stroke="${artworkColors.text.primary}" stroke-width="6"/><text x="80" y="131" text-anchor="middle" fill="${artworkColors.text.primary}" font-family="sans-serif" font-weight="bold" font-size="17">${title}</text></svg>`,
    )}`,
);
const coverImageUrls = {
  "daily-shadowing": artwork,
  "two-covers": artwork.slice(0, 2),
  "long-title": artwork.slice(0, 1),
};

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
    name: "A very long playlist name that should wrap to two lines below the cover",
    createdAt: "2026-06-01T11:00:00Z",
    updatedAt: "2026-06-01T11:00:00Z",
    items: [{ episodeId: 601, addedAt: "2026-06-01T11:00:00Z" }],
  },
  {
    id: "two-covers",
    name: "Weekend Listening",
    createdAt: "2026-06-01T12:00:00Z",
    updatedAt: "2026-06-01T12:00:00Z",
    items: [
      { episodeId: 701, addedAt: "2026-06-01T12:00:00Z" },
      { episodeId: 702, addedAt: "2026-06-01T12:05:00Z" },
    ],
  },
];

function StoryFrame({ children }: { children: ReactNode }) {
  const { surfaces } = useMobileTheme();
  return <View style={[surfaces.page, styles.frame]}>{children}</View>;
}

const styles = StyleSheet.create({
  frame: { flex: 1, padding: 16 },
});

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
        coverImageUrls={coverImageUrls}
      />
    </StoryFrame>
  ),
};

export const CoversLight = {
  ...DeleteEnabled,
  parameters: { theme: "light" },
};

export const CoversDark = {
  ...DeleteEnabled,
  parameters: { theme: "dark" },
};

function LongPressDeleteStory() {
  const [isDeleteVisible, setIsDeleteVisible] = useState(true);
  return (
    <StoryFrame>
      <PodcastPlaylistCard
        playlist={playlists[0]}
        coverImageUrls={artwork}
        isDeleteVisible={isDeleteVisible}
        onShowDelete={() => setIsDeleteVisible(true)}
        onDismissDelete={() => setIsDeleteVisible(false)}
        isPlaybackDisabled={false}
        isPlaying={false}
        onOpenPlaylist={noop}
        onPlayFromTop={noop}
        onDeletePlaylist={noop}
      />
    </StoryFrame>
  );
}

export const LongPressDeleteLight = {
  render: () => <LongPressDeleteStory />,
  parameters: { theme: "light" },
};

export const LongPressDeleteDark = {
  ...LongPressDeleteLight,
  parameters: { theme: "dark" },
};

export const PlayLoadingDisabled = {
  render: () => (
    <StoryFrame>
      <SurfaceCard variant="default" className="mb-3 gap-1 p-4">
        <Text className="text-text-primary text-base font-bold">
          Play from top
        </Text>
        <Text className="text-text-muted text-xs">
          One playlist is starting playback; other play buttons stay disabled.
        </Text>
      </SurfaceCard>
      <PodcastPlaylistListSurface
        playlists={playlists}
        playingPlaylistId="daily-shadowing"
        coverImageUrls={coverImageUrls}
        onOpenPlaylist={noop}
        onPlayFromTop={noop}
        onDeletePlaylist={noop}
      />
    </StoryFrame>
  ),
};
