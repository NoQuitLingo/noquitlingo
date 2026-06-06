// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import PodcastEpisodeListItem from "./PodcastEpisodeListItem";

vi.mock("../../components/podcast/EpisodeSwipeCard", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/podcast/PodcastCoverPlayButton", () => ({
  default: ({ imageUrl }: { imageUrl?: string | null }) => (
    <div data-testid="podcast-cover" data-image-url={imageUrl || ""} />
  ),
}));

const baseProps = {
  itemRef: undefined,
  isCurrentEpisode: false,
  isPlaying: false,
  isLoading: false,
  isFinished: false,
  isOffline: false,
  position: 0,
  progressPercent: 0,
  isDownloading: false,
  isDownloadError: false,
  isFavorite: false,
  isFavoriteLoading: false,
  mobileActions: [],
  swipedEpisodeId: null,
  onSwipedEpisodeChange: vi.fn(),
  showSwipeHint: false,
  showTranscriptActionHint: false,
  transcriptStatusIconKind: "minus" as const,
  transcriptBadgeMeta: { label: "Transcript Missing", className: "" },
  onPlay: vi.fn(),
  onToggleFavorite: vi.fn(),
  onOpenPlaylist: vi.fn(),
  intensiveListeningButton: null,
  downloadButton: null,
};

describe("PodcastEpisodeListItem", () => {
  it("uses the feed image when the episode artwork source is the same feed image", () => {
    const feedImageUrl = "https://cdn.example.com/feed.jpg";
    const feedArtworkUrl = "/api/podcast/feed/7/artwork?variant=thumb";

    render(
      <PodcastEpisodeListItem
        {...baseProps}
        feedImageUrl={feedArtworkUrl}
        feedImageSourceUrl={feedImageUrl}
        episode={{
          id: 1,
          title: "Episode 1",
          image_url: feedImageUrl,
          artwork: {
            thumbnail_url: "/api/podcast/episode/1/artwork?variant=thumb",
            image_url: feedImageUrl,
          },
          duration_seconds: 60,
          file_size: 1024,
        }}
      />,
    );

    expect(screen.getByTestId("podcast-cover").getAttribute("data-image-url")).toBe(
      "http://localhost:3000/api/podcast/feed/7/artwork?variant=thumb",
    );
  });
});
