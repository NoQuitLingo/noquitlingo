import { describe, expect, it, vi } from "vitest";
vi.mock(
  "./PodcastArtworkImage",
  () => import("../../test/uncachedImageViewMock"),
);
import { renderToString } from "react-dom/server";

import PodcastCoverPlayButton from "./PodcastCoverPlayButton";

describe("PodcastCoverPlayButton", () => {
  it("shows a spinner while current episode is loading", () => {
    const html = renderToString(
      <PodcastCoverPlayButton
        imageUrl="https://example.com/cover.jpg"
        isCurrent={true}
        isPlaying={false}
        isLoading={true}
      />,
    );

    expect(html).toContain("animate-spin");
  });

  it("shows pause icon when current episode is playing", () => {
    const html = renderToString(
      <PodcastCoverPlayButton
        imageUrl="https://example.com/cover.jpg"
        isCurrent={true}
        isPlaying={true}
        isLoading={false}
      />,
    );

    expect(html).toContain("lucide-pause");
  });
});
