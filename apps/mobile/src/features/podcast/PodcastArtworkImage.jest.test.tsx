import React, { act } from "react";
import { render, screen } from "@testing-library/react-native";

import { PodcastArtworkImage } from "./PodcastArtworkImage";

jest.mock("lucide-react-native", () => ({
  Headphones: () => null,
}));

const getRenderedImageUri = () =>
  (screen.getByTestId("podcast-artwork-image").props.source as { uri: string })
    .uri;

describe("PodcastArtworkImage", () => {
  it("retries artwork URIs when the candidate list changes", () => {
    const view = render(<PodcastArtworkImage uris={["download-cover"]} />);
    expect(getRenderedImageUri()).toBe("download-cover");

    act(() => {
      screen.getByTestId("podcast-artwork-image").props.onError();
    });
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
