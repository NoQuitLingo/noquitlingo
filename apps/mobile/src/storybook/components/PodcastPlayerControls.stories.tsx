import { useState } from "react";
import { Text, TouchableOpacity, View } from "react-native";

import { PodcastPlayerAdjustmentModal } from "../../features/podcast/PodcastPlayerAdjustmentModal";
import { PodcastPlaylistModal } from "../../features/podcast/PodcastPlaylistModal";
import { PodcastSeekBar } from "../../features/podcast/PodcastSeekBar";
import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Components/Mobile/Podcast Player Controls",
};

export default meta;

const playlists: PodcastPlaylist[] = [
  {
    id: "daily",
    name: "Daily Shadowing",
    createdAt: "2026-05-31T10:00:00Z",
    updatedAt: "2026-05-31T10:00:00Z",
    items: [{ episodeId: 42, addedAt: "2026-05-31T10:00:00Z" }],
  },
  {
    id: "review",
    name: "Review Later",
    createdAt: "2026-05-31T10:00:00Z",
    updatedAt: "2026-05-31T10:00:00Z",
    items: [],
  },
];

function PlaylistModalStateStory() {
  const { STYLE_BORDER_PRIMARY } = usePodcastStyles();
  const [visible, setVisible] = useState(true);

  return (
    <View className="gap-3">
      <SurfaceCard variant="default" className="gap-2">
        <Text className="text-text-primary text-base font-bold">
          Add to playlist modal
        </Text>
        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => setVisible(true)}
          className="items-center rounded-2xl border border-action-primary-bg px-4 py-3"
          style={STYLE_BORDER_PRIMARY}
        >
          <Text className="text-action-primary-bg text-xs font-bold uppercase tracking-widest">
            Open modal
          </Text>
        </TouchableOpacity>
      </SurfaceCard>
      <PodcastPlaylistModal
        visible={visible}
        episodeId={42}
        playlists={playlists}
        feedbackMessage="Episode already exists in Daily Shadowing."
        feedbackTone="info"
        onClose={() => setVisible(false)}
        onCreatePlaylist={() => {}}
        onSelectPlaylist={() => {}}
      />
    </View>
  );
}

export const SeekBarStates = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="gap-2">
        <Text className="text-text-primary text-base font-bold">
          In progress
        </Text>
        <PodcastSeekBar
          positionMillis={90_000}
          durationMillis={300_000}
          onSeek={() => {}}
        />
      </SurfaceCard>
      <SurfaceCard variant="subtle" className="gap-2">
        <Text className="text-text-primary text-base font-bold">
          No duration
        </Text>
        <PodcastSeekBar
          positionMillis={0}
          durationMillis={0}
          onSeek={() => {}}
        />
      </SurfaceCard>
    </View>
  ),
};

export const AdjustmentModalSpeed = {
  render: () => (
    <PodcastPlayerAdjustmentModal
      visible
      mode="speed"
      playbackRateLabel="1.2x"
      canDecreaseSpeed
      canIncreaseSpeed
      captionLookaheadLabel="0.0s"
      canDecreaseCaptionLookahead={false}
      canIncreaseCaptionLookahead={false}
      liveCaptionsOpen={false}
      liveCaptionStatus="idle"
      onClose={() => {}}
      onDecreaseSpeed={() => {}}
      onIncreaseSpeed={() => {}}
      onDecreaseCaptionLookahead={() => {}}
      onIncreaseCaptionLookahead={() => {}}
      onStopLiveCaptions={() => {}}
    />
  ),
};

export const AdjustmentModalCaptions = {
  render: () => (
    <PodcastPlayerAdjustmentModal
      visible
      mode="caption-offset"
      playbackRateLabel="1.0x"
      canDecreaseSpeed={false}
      canIncreaseSpeed={false}
      captionLookaheadLabel="+0.4s"
      canDecreaseCaptionLookahead
      canIncreaseCaptionLookahead
      liveCaptionsOpen
      liveCaptionStatus="listening"
      onClose={() => {}}
      onDecreaseSpeed={() => {}}
      onIncreaseSpeed={() => {}}
      onDecreaseCaptionLookahead={() => {}}
      onIncreaseCaptionLookahead={() => {}}
      onStopLiveCaptions={() => {}}
    />
  ),
};

export const PlaylistModalStates = {
  render: () => <PlaylistModalStateStory />,
};
