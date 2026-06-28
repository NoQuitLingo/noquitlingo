import { render, screen } from "@testing-library/react";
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

  it("resolves backend-relative channel artwork before rendering img src", () => {
    render(
      <PodcastChannelRanking
        channels={[
          {
            feed_id: 9,
            title: "Relative Artwork",
            image_url: "/api/podcast/feed/9/image",
            total_seconds: 60,
            total_minutes: 1,
          },
        ]}
      />,
    );

    const image = screen.getByRole("img", { name: "Relative Artwork" });
    expect(image).not.toHaveAttribute("src", "/api/podcast/feed/9/image");
    expect(image.getAttribute("src")).toContain("/api/podcast/feed/9/image");
  });
});
