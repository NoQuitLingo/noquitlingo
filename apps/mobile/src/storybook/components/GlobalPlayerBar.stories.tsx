import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { PlayerBarView } from "../../components/PlayerBarView";
import { MiniPlayerProgressRing } from "../../components/ui/MiniPlayerProgressRing";

const meta = {
  title: "Components/Mobile/Global Player Bar",
};

export default meta;

const localArtwork = require("../../../assets/icon.png") as number;

function PlayerBarStoryFrame({ children }: { children: ReactNode }) {
  return <View className="relative h-28 bg-surface-canvas">{children}</View>;
}

const noop = () => {};

function ProgressDialStory({
  durationMillis = 1_000_000,
  isPlaying = false,
}: {
  durationMillis?: number;
  isPlaying?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(true);
  return (
    <PlayerBarStoryFrame>
      <PlayerBarView
        title="Careful Listening: Stress Patterns"
        artworkSource={localArtwork}
        progressRing={
          <MiniPlayerProgressRing
            positionMillis={420_000}
            durationMillis={durationMillis}
          />
        }
        durationSeconds={durationMillis / 1000}
        collapsed={collapsed}
        onCollapsedChange={setCollapsed}
        isPlaying={isPlaying}
        isLoading={false}
        shouldPauseOnToggle={isPlaying}
        bottomClassName="bottom-3"
        onPress={noop}
        onTogglePlay={noop}
        onOpenCurrentList={noop}
        onClose={noop}
      />
    </PlayerBarStoryFrame>
  );
}

export const FoldedLiquidCrown = {
  render: () => <ProgressDialStory />,
};

export const FoldedLiquidCrownPlaying = {
  render: () => <ProgressDialStory isPlaying />,
};

export const FoldedUnknownDuration = {
  render: () => <ProgressDialStory durationMillis={0} />,
};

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
