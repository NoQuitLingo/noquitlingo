import { useState } from "react";
import { Text, TouchableOpacity, View } from "react-native";

import { PodcastLiveCaptionControl } from "../../features/podcast/PodcastLiveCaptionControl";
import { usePodcastPlayerAdjustment } from "../../features/podcast/usePodcastPlayerAdjustment";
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
        onCreatePlaylist={async () => false}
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

const captionControlProps = {
  enabled: false,
  expanded: false,
  connecting: false,
  unavailable: false,
  unavailableMessage: "Live captions are unavailable on this device.",
  timingLabel: "+4 sec",
  canDecrease: true,
  canIncrease: true,
  onPress: () => {},
  onDecrease: () => {},
  onIncrease: () => {},
};

function LiveCaptionStatesStory() {
  return (
    <View style={{ alignItems: "flex-start", gap: 16 }}>
      <PodcastLiveCaptionControl {...captionControlProps} />
      <PodcastLiveCaptionControl {...captionControlProps} enabled />
      <PodcastLiveCaptionControl {...captionControlProps} enabled expanded />
      <PodcastLiveCaptionControl {...captionControlProps} enabled connecting />
      <PodcastLiveCaptionControl
        {...captionControlProps}
        enabled
        expanded
        connecting
      />
      <PodcastLiveCaptionControl {...captionControlProps} unavailable />
      <PodcastLiveCaptionControl
        {...captionControlProps}
        enabled
        expanded
        timingLabel="+8 sec"
        canIncrease={false}
      />
    </View>
  );
}

function LiveCaptionInteractionStory() {
  const [enabled, setEnabled] = useState(false);
  const [offset, setOffset] = useState(4);
  const {
    activeAdjustment,
    expandAdjustmentControl,
    collapseAdjustmentControl,
    resetAdjustmentAutoFold,
  } = usePodcastPlayerAdjustment();
  return (
    <View style={{ alignItems: "flex-start" }}>
      <PodcastLiveCaptionControl
        {...captionControlProps}
        enabled={enabled}
        expanded={activeAdjustment === "caption-offset"}
        timingLabel={`${offset > 0 ? "+" : ""}${offset} sec`}
        canDecrease={offset > -3}
        canIncrease={offset < 8}
        onDecrease={() => {
          resetAdjustmentAutoFold();
          setOffset((value) => Math.max(-3, value - 0.5));
        }}
        onIncrease={() => {
          resetAdjustmentAutoFold();
          setOffset((value) => Math.min(8, value + 0.5));
        }}
        onPress={() => {
          if (enabled && activeAdjustment === "caption-offset") {
            setEnabled(false);
            collapseAdjustmentControl();
          } else {
            setEnabled(true);
            expandAdjustmentControl("caption-offset");
          }
        }}
      />
    </View>
  );
}

export const LiveCaptionStatesLight = {
  parameters: { theme: "light" },
  render: () => <LiveCaptionStatesStory />,
};

export const LiveCaptionStatesDark = {
  parameters: { theme: "dark" },
  render: () => <LiveCaptionStatesStory />,
};

export const LiveCaptionInteraction = {
  render: () => <LiveCaptionInteractionStory />,
};

export const PlaylistModalStates = {
  render: () => <PlaylistModalStateStory />,
};
