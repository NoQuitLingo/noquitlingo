import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Download, Heart, ListPlus } from "lucide-react";

import EpisodeSwipeCard from "../../components/podcast/EpisodeSwipeCard";
import PodcastCoverPlayButton from "../../components/podcast/PodcastCoverPlayButton";
import PodcastEpisodeListItem from "../../views/podcast/PodcastEpisodeListItem";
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

const transcriptReady = {
  label: "Transcript ready",
  className: "border-semantic-success/30 bg-semantic-success/10 text-semantic-success",
};

const transcriptQueued = {
  label: "Queued",
  className: "border-accent-primary/30 bg-accent-primary/10 text-accent-primary",
};

const transcriptMissing = {
  label: "No transcript",
  className: "border-border bg-bg-elevated text-text-muted",
};

const iconButtonClass =
  "inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border text-text-muted transition-colors hover:border-accent-primary/30 hover:text-accent-primary";

function EpisodeListFixtures() {
  const [swipedEpisodeId, setSwipedEpisodeId] = useState<number | string | null>(
    null,
  );

  const mobileActions = [
    {
      icon: <Download className="h-4 w-4" />,
      onClick: noop,
      className: "bg-bg-elevated text-text-primary border border-border",
      title: "Download",
    },
    {
      icon: <Heart className="h-4 w-4" />,
      onClick: noop,
      className:
        "bg-semantic-danger/15 text-semantic-danger border border-semantic-danger/30",
      title: "Favorite",
    },
    {
      icon: <ListPlus className="h-4 w-4" />,
      onClick: noop,
      className:
        "bg-accent-primary/15 text-accent-primary border border-accent-primary/30",
      title: "Playlist",
    },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <PodcastEpisodeListItem
        episode={{
          id: 101,
          title:
            "How to hear unstressed function words in fast workplace conversations",
          published_at: "2026-05-18T09:00:00Z",
          duration_seconds: 1740,
          file_size: 34_000_000,
          chapters: [{ title: "Opening" }, { title: "Practice" }],
        }}
        isCurrentEpisode
        isPlaying
        isLoading={false}
        isFinished={false}
        isOffline
        position={640}
        progressPercent={37}
        isDownloading={false}
        isDownloadError={false}
        isFavorite
        mobileActions={mobileActions}
        swipedEpisodeId={swipedEpisodeId}
        onSwipedEpisodeChange={setSwipedEpisodeId}
        showSwipeHint
        showTranscriptActionHint
        transcriptStatusIconKind="check"
        transcriptBadgeMeta={transcriptReady}
        onPlay={noop}
        onToggleFavorite={noop}
        onOpenPlaylist={noop}
        intensiveListeningButton={
          <button type="button" className={iconButtonClass} title="Intensive listening">
            CC
          </button>
        }
        downloadButton={
          <button type="button" className={iconButtonClass} title="Downloaded">
            <Download className="h-5 w-5" />
          </button>
        }
      />

      <PodcastEpisodeListItem
        episode={{
          id: 102,
          title:
            "Dense item with a long title, queued transcription, active download, and no artwork fallback",
          published_at: "2026-05-11T09:00:00Z",
          duration_seconds: 2580,
          file_size: 48_500_000,
        }}
        isCurrentEpisode={false}
        isPlaying={false}
        isLoading={false}
        isFinished={false}
        isOffline={false}
        position={0}
        progressPercent={0}
        isDownloading
        isDownloadError={false}
        isFavorite={false}
        mobileActions={mobileActions}
        swipedEpisodeId={swipedEpisodeId}
        onSwipedEpisodeChange={setSwipedEpisodeId}
        showSwipeHint={false}
        showTranscriptActionHint={false}
        transcriptStatusIconKind="loader"
        transcriptBadgeMeta={transcriptQueued}
        onPlay={noop}
        onToggleFavorite={noop}
        onOpenPlaylist={noop}
        intensiveListeningButton={null}
        downloadButton={
          <button type="button" className={iconButtonClass} title="Downloading">
            <Download className="h-5 w-5 animate-pulse" />
          </button>
        }
      />

      <PodcastEpisodeListItem
        episode={{
          id: 103,
          title: "Finished episode with muted metadata and missing transcript",
          published_at: "2026-04-29T09:00:00Z",
          duration_seconds: 1260,
        }}
        isCurrentEpisode={false}
        isPlaying={false}
        isLoading={false}
        isFinished
        isOffline={false}
        position={1260}
        progressPercent={100}
        isDownloading={false}
        isDownloadError
        isFavorite={false}
        mobileActions={mobileActions}
        swipedEpisodeId={swipedEpisodeId}
        onSwipedEpisodeChange={setSwipedEpisodeId}
        showSwipeHint={false}
        showTranscriptActionHint={false}
        transcriptStatusIconKind="minus"
        transcriptBadgeMeta={transcriptMissing}
        onPlay={noop}
        onToggleFavorite={noop}
        onOpenPlaylist={noop}
        intensiveListeningButton={null}
        downloadButton={
          <button type="button" className={iconButtonClass} title="Retry download">
            !
          </button>
        }
      />
    </div>
  );
}

export const EpisodeListItemStates: Story = {
  render: () => (
    <StorySection
      title="PodcastEpisodeListItem"
      description="Current playback, offline/favorite, queued transcription, download, missing transcript, and finished states."
    >
      <EpisodeListFixtures />
    </StorySection>
  ),
};
