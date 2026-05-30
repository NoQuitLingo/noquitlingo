import React from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

import { PodcastArtworkImage } from "./PodcastArtworkImage";

vi.mock("lucide-react-native", () => ({
  Headphones: (props: unknown) => React.createElement("Headphones", props),
}));

const getRenderedImageUri = (tree: ReturnType<typeof create>) =>
  (tree.root.findByType("ExpoImage").props.source as { uri: string }).uri;

describe("PodcastArtworkImage", () => {
  it("retries an artwork URI when the candidate list changes", () => {
    let tree!: ReturnType<typeof create>;

    act(() => {
      tree = create(<PodcastArtworkImage uris={["download-cover"]} />);
    });
    expect(getRenderedImageUri(tree)).toBe("download-cover");

    act(() => {
      tree.root.findByType("ExpoImage").props.onError();
    });
    expect(() => tree.root.findByType("ExpoImage")).toThrow();

    act(() => {
      tree.update(
        <PodcastArtworkImage uris={["current-cover", "download-cover"]} />,
      );
    });
    expect(getRenderedImageUri(tree)).toBe("current-cover");

    act(() => {
      tree.update(<PodcastArtworkImage uris={["download-cover"]} />);
    });
    expect(getRenderedImageUri(tree)).toBe("download-cover");
  });
});
