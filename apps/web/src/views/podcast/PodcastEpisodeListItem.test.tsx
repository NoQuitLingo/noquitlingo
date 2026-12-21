// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { PodcastDownloadedButton } from "../../components/podcast/PodcastDownloadedButton";
import PodcastEpisodeListItem from "./PodcastEpisodeListItem";

vi.mock("../../components/podcast/EpisodeSwipeCard", () => ({
  default: ({
    children,
    className,
  }: {
    children: ReactNode;
    className?: string;
  }) => (
    <div className={className} data-testid="episode-surface">
      {children}
    </div>
  ),
}));

vi.mock("../../components/podcast/PodcastCoverPlayButton", () => ({
  default: ({
    imageUrl,
    sizeClassName,
  }: {
    imageUrl?: string | null;
    sizeClassName?: string;
  }) => (
    <div
      className={sizeClassName}
      data-testid="podcast-cover"
      data-image-url={imageUrl || ""}
    />
  ),
}));

const baseProps = {
  itemRef: undefined,
  isCurrentEpisode: false,
  isPlaying: false,
  isLoading: false,
  isFinished: false,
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

    const { rerender } = render(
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

    expect(
      screen.getByTestId("podcast-cover").getAttribute("data-image-url"),
    ).toBe("http://localhost:3000/api/podcast/feed/7/artwork?variant=thumb");
    expect(screen.getByTestId("podcast-cover")).toHaveClass(
      "h-12",
      "w-12",
      "sm:h-14",
      "sm:w-14",
    );
    expect(screen.getByTestId("episode-surface")).toHaveClass(
      "border-b",
      "border-border-subtle",
      "bg-surface-canvas/40",
      "hover:bg-surface-raisedHover/60",
    );
    expect(screen.getByTitle("Add episode to playlist")).toHaveClass(
      "h-10",
      "w-10",
      "rounded-lg",
    );

    rerender(
      <PodcastEpisodeListItem
        {...baseProps}
        isFinished
        feedImageUrl={feedArtworkUrl}
        feedImageSourceUrl={feedImageUrl}
        episode={{
          id: 1,
          title: "Episode 1",
          image_url: feedImageUrl,
          duration_seconds: 60,
        }}
      />,
    );
    expect(screen.getByTestId("episode-surface")).toHaveClass(
      "bg-surface-canvas/40",
    );
    expect(screen.getByTestId("episode-surface")).not.toHaveClass(
      "bg-surface-raised/50",
    );
  });

  it("keeps the download indicator on the action and out of the episode title", () => {
    render(
      <PodcastEpisodeListItem
        {...baseProps}
        episode={{ id: 3, title: "Saved episode" }}
        downloadButton={<PodcastDownloadedButton onClick={vi.fn()} />}
      />,
    );

    const title = screen.getByRole("heading", { name: "Saved episode" });
    expect(title.querySelector("svg")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Downloaded.*remove/i }),
    ).toBeInTheDocument();
  });

  it("keeps finished styling and actions without completion or transcript labels", () => {
    const onIntensiveListening = vi.fn();
    render(
      <PodcastEpisodeListItem
        {...baseProps}
        episode={{ id: 2, title: "Episode 2", duration_seconds: 60 }}
        isFinished
        intensiveListeningButton={
          <button onClick={onIntensiveListening}>
            Open intensive listening
          </button>
        }
      />,
    );

    const title = screen.getByText("Episode 2");
    expect(title).toHaveClass("text-text-muted");
    expect(title).not.toHaveClass("line-through");
    expect(
      screen.queryByText(
        /Completed|No Transcript|Transcript Failed|Transcript Ready|Transcribing/i,
      ),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Open intensive listening" }),
    );
    expect(onIntensiveListening).toHaveBeenCalledTimes(1);
  });
});
