import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { PodcastArtworkImage } from "./PodcastArtworkImage";

// Candidate selection is this component's contract; scoped cache behavior is
// exercised with its real shared view model in CachedCoverImage.test.tsx.
jest.mock("../../components/CachedCoverImage", () => ({
  CachedCoverImage: require("expo-image").Image,
}));

jest.mock("lucide-react-native", () => ({
  Headphones: () => null,
}));

const getRenderedImageUri = () =>
  (screen.getByTestId("podcast-artwork-image").props.source as { uri: string })
    .uri;

describe("PodcastArtworkImage", () => {
  it("falls back from large player artwork to the existing thumbnail", () => {
    render(
      <PodcastArtworkImage
        uris={[
          "https://api.test/episode/42/artwork?variant=large",
          "https://api.test/episode/42/artwork?variant=thumb",
        ]}
      />,
    );
    expect(getRenderedImageUri()).toContain("variant=large");

    fireEvent(screen.getByTestId("podcast-artwork-image"), "error");
    expect(getRenderedImageUri()).toContain("variant=thumb");
  });

  it("retries artwork URIs when the candidate list changes", () => {
    const view = render(<PodcastArtworkImage uris={["download-cover"]} />);
    expect(getRenderedImageUri()).toBe("download-cover");

    fireEvent(screen.getByTestId("podcast-artwork-image"), "error");
    expect(screen.queryByTestId("podcast-artwork-image")).toBeNull();
    expect(screen.getByTestId("podcast-artwork-fallback")).toBeTruthy();

    view.rerender(
      <PodcastArtworkImage uris={["current-cover", "download-cover"]} />,
    );
    expect(getRenderedImageUri()).toBe("current-cover");

    view.rerender(<PodcastArtworkImage uris={["download-cover"]} />);
    expect(getRenderedImageUri()).toBe("download-cover");
  });
});
