import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Download, Heart, ListPlus } from "lucide-react";

import EpisodeSwipeCard from "../../components/podcast/EpisodeSwipeCard";
import PodcastCoverPlayButton from "../../components/podcast/PodcastCoverPlayButton";
import { StorySection } from "../storybook-layout";

const meta = {
  title: "Components/Web/Podcast",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

export const CoverPlayButtonStates: Story = {
  render: () => (
    <div className="min-h-screen bg-bg-base p-6">
      <StorySection
        title="PodcastCoverPlayButton"
        description="Playback, loading, finished, fallback artwork, and download progress states."
      >
        <div className="flex flex-wrap gap-5">
          <PodcastCoverPlayButton isCurrent={false} isPlaying={false} onClick={noop} />
          <PodcastCoverPlayButton isCurrent isPlaying onClick={noop} />
          <PodcastCoverPlayButton isCurrent isPlaying={false} isLoading onClick={noop} />
          <PodcastCoverPlayButton isCurrent={false} isPlaying={false} isFinished onClick={noop} />
          <PodcastCoverPlayButton
            isCurrent={false}
            isPlaying={false}
            isDownloading
            downloadProgress={64}
            onClick={noop}
          />
        </div>
      </StorySection>
    </div>
  ),
};

function SwipeCardFixture() {
  const [expandedId, setExpandedId] = useState<number | string | null>("episode-1");

  return (
    <EpisodeSwipeCard
      episodeId="episode-1"
      expandedId={expandedId}
      onExpandedChange={setExpandedId}
      actions={[
        {
          icon: <Download className="h-4 w-4" />,
          onClick: noop,
          className: "bg-bg-elevated text-text-primary border border-border",
          title: "Download",
        },
        {
          icon: <Heart className="h-4 w-4" />,
          onClick: noop,
          className: "bg-semantic-danger/15 text-semantic-danger border border-semantic-danger/30",
          title: "Favorite",
        },
        {
          icon: <ListPlus className="h-4 w-4" />,
          onClick: noop,
          className: "bg-accent-primary/15 text-accent-primary border border-accent-primary/30",
          title: "Playlist",
        },
      ]}
      className="max-w-md"
    >
      <div className="rounded-2xl border border-border bg-bg-surface p-4 shadow-card">
        <div className="flex items-center gap-4">
          <PodcastCoverPlayButton isCurrent isPlaying={false} sizeClassName="h-16 w-16" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-text-primary">Why spoken English feels fast</p>
            <p className="mt-1 text-sm text-text-secondary">
              Swipe rail is controlled open in this story to review mobile action density.
            </p>
          </div>
        </div>
      </div>
    </EpisodeSwipeCard>
  );
}

export const EpisodeSwipeActions: Story = {
  globals: {
    viewport: { value: "lumoraMobileWeb", isRotated: false },
  },
  parameters: {
    docs: {
      story: { inline: false, height: "420px" },
    },
  },
  render: () => (
    <div className="min-h-screen bg-bg-base p-6">
      <StorySection
        title="EpisodeSwipeCard"
        description="Mobile-only swipe rail in the Lumora Mobile Web viewport. Drag left/right with mouse or touch to test it."
      >
        <SwipeCardFixture />
      </StorySection>
    </div>
  ),
};
