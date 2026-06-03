import type { ReactNode } from "react";
import { View } from "react-native";

import { PlayerBarView } from "../../components/PlayerBarView";

const meta = {
  title: "Components/Mobile/Global Player Bar",
};

export default meta;

const localArtwork = require("../../../assets/icon.png") as number;

function PlayerBarStoryFrame({
  children,
}: {
  children: ReactNode;
}) {
  return <View className="relative h-28 bg-surface-canvas">{children}</View>;
}

const noop = () => {};

export const Playing = {
  render: () => (
    <PlayerBarStoryFrame>
      <PlayerBarView
        title="Careful Listening: Stress Patterns"
        artworkSource={localArtwork}
        durationSeconds={1480}
        isPlaying
        isLoading={false}
        shouldPauseOnToggle
        bottomClassName="bottom-3"
        onPress={noop}
        onTogglePlay={noop}
        onOpenCurrentList={noop}
        onClose={noop}
      />
    </PlayerBarStoryFrame>
  ),
};

export const Paused = {
  render: () => (
    <PlayerBarStoryFrame>
      <PlayerBarView
        title="Daily English Review"
        artworkSource={localArtwork}
        durationSeconds={905}
        isPlaying={false}
        isLoading={false}
        shouldPauseOnToggle={false}
        bottomClassName="bottom-3"
        onPress={noop}
        onTogglePlay={noop}
        onOpenCurrentList={noop}
        onClose={noop}
      />
    </PlayerBarStoryFrame>
  ),
};

export const Buffering = {
  render: () => (
    <PlayerBarStoryFrame>
      <PlayerBarView
        title="Loading the next practice segment"
        artworkSource={localArtwork}
        durationSeconds={1260}
        isPlaying={false}
        isLoading
        shouldPauseOnToggle
        bottomClassName="bottom-3"
        onPress={noop}
        onTogglePlay={noop}
        onOpenCurrentList={noop}
        onClose={noop}
      />
    </PlayerBarStoryFrame>
  ),
};

export const MissingArtworkFallback = {
  render: () => (
    <PlayerBarStoryFrame>
      <PlayerBarView
        title="Episode without cover art"
        durationSeconds={640}
        isPlaying={false}
        isLoading={false}
        shouldPauseOnToggle={false}
        bottomClassName="bottom-3"
        onPress={noop}
        onTogglePlay={noop}
        onOpenCurrentList={noop}
        onClose={noop}
      />
    </PlayerBarStoryFrame>
  ),
};

export const LongTitleTruncation = {
  render: () => (
    <PlayerBarStoryFrame>
      <PlayerBarView
        title="A very long global player title that should truncate cleanly without pushing the playback controls off screen"
        artworkSource={localArtwork}
        durationSeconds={3599}
        isPlaying
        isLoading={false}
        shouldPauseOnToggle
        bottomClassName="bottom-3"
        onPress={noop}
        onTogglePlay={noop}
        onOpenCurrentList={noop}
        onClose={noop}
      />
    </PlayerBarStoryFrame>
  ),
};
