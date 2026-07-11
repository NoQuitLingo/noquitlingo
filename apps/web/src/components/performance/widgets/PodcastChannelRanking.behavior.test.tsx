import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import PodcastChannelRanking from "./PodcastChannelRanking";

describe("PodcastChannelRanking", () => {
  it("shows sub-minute positive listening time in seconds", () => {
    render(
      <PodcastChannelRanking
        channels={[
          {
            feed_id: 16,
            title: "Huberman Lab",
            total_seconds: 20,
            total_minutes: 0,
          },
          {
            feed_id: 17,
            title: "Latent Space: The AI Engineer Podcast",
            total_seconds: 15,
            total_minutes: 0,
          },
        ]}
      />,
    );

    expect(screen.getByText("35s total")).toBeInTheDocument();
    expect(screen.getByText("20s")).toBeInTheDocument();
    expect(screen.getByText("15s")).toBeInTheDocument();
    expect(screen.queryByText("0m")).not.toBeInTheDocument();
  });

  it("uses a compressed scale so mid-ranked channels remain visually distinct", () => {
    const { container } = render(
      <PodcastChannelRanking
        channels={[
          {
            feed_id: 1,
            title: "50 Hour Channel",
            total_seconds: 50 * 60 * 60,
            total_minutes: 3000,
          },
          {
            feed_id: 2,
            title: "Two Hour Channel",
            total_seconds: 2 * 60 * 60,
            total_minutes: 120,
          },
          {
            feed_id: 3,
            title: "Thirty Minute Channel",
            total_seconds: 30 * 60,
            total_minutes: 30,
          },
          {
            feed_id: 4,
            title: "Twenty Second Channel",
            total_seconds: 20,
            total_minutes: 0,
          },
        ]}
      />,
    );

    const bars = Array.from(
      container.querySelectorAll<HTMLElement>('div[style*="width"]'),
    );
    expect(bars.map((bar) => bar.style.width)).toEqual([
      "100%",
      "20%",
      "10%",
      "3%",
    ]);
  });

  it("loads channel artwork through the backend cache and keeps it after success", async () => {
    render(
      <PodcastChannelRanking
        channels={[
          {
            feed_id: 9,
            title: "Cached Artwork",
            image_url: "https://images.example.com/direct-cover.jpg",
            total_seconds: 60,
            total_minutes: 1,
          },
        ]}
      />,
    );

    const image = await screen.findByRole("img", { name: "Cached Artwork" });
    expect(image).not.toHaveAttribute(
      "src",
      "https://images.example.com/direct-cover.jpg",
    );
    expect(image.getAttribute("src")).toContain(
      "/api/podcast/feed/9/artwork?variant=thumb",
    );
    expect(image).toHaveClass("opacity-0");

    fireEvent.load(image);

    expect(screen.getByRole("img", { name: "Cached Artwork" })).toHaveClass(
      "opacity-100",
    );
  });

  it("replaces failed channel artwork with an intentional fallback", async () => {
    render(
      <PodcastChannelRanking
        channels={[
          {
            feed_id: 10,
            title: "Unavailable Artwork",
            image_url: "https://images.example.com/unavailable-cover.jpg",
            total_seconds: 60,
            total_minutes: 1,
          },
        ]}
      />,
    );

    const image = await screen.findByRole("img", {
      name: "Unavailable Artwork",
    });
    fireEvent.error(image);

    expect(
      screen.queryByRole("img", { name: "Unavailable Artwork" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("img", {
        name: "Unavailable Artwork podcast cover unavailable",
      }),
    ).toBeInTheDocument();
  });
});
