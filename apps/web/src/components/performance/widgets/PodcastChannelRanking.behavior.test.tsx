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
});
