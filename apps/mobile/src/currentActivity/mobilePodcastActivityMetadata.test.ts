import { cleanup, renderHook } from "@testing-library/react-native/pure";
import { afterEach, describe, expect, it } from "vitest";

import {
  clearMobilePodcastActivityMetadataForTest,
  getMobilePodcastActivityMetadata,
  usePublishMobilePodcastActivityMetadata,
  type MobilePodcastActivityMetadata,
} from "./mobilePodcastActivityMetadata";

afterEach(() => {
  cleanup();
  clearMobilePodcastActivityMetadataForTest();
});

describe("Mobile Podcast metadata publication", () => {
  it("retains captions across unrelated renders and clears only on unmount", () => {
    const metadata: MobilePodcastActivityMetadata = {
      currentFeed: { title: "Source feed" },
      playbackSource: { mode: "single", entryPoint: "player" },
      liveCaptions: {
        enabled: true,
        status: "listening",
        partialText: "Current caption",
      },
    };
    const view = renderHook(
      ({ value }: { value: MobilePodcastActivityMetadata; position: number }) =>
        usePublishMobilePodcastActivityMetadata(value),
      { initialProps: { value: metadata, position: 0 } },
    );
    expect(getMobilePodcastActivityMetadata()).toBe(metadata);
    view.rerender({ value: metadata, position: 250 });
    view.rerender({ value: metadata, position: 500 });
    expect(getMobilePodcastActivityMetadata()).toBe(metadata);
    expect(getMobilePodcastActivityMetadata().liveCaptions?.partialText).toBe(
      "Current caption",
    );

    const replacement: MobilePodcastActivityMetadata = {
      ...metadata,
      liveCaptions: { enabled: true, status: "paused" },
    };
    view.rerender({ value: replacement, position: 500 });
    expect(getMobilePodcastActivityMetadata()).toBe(replacement);
    view.unmount();
    expect(getMobilePodcastActivityMetadata()).toEqual({
      ...replacement,
      liveCaptions: undefined,
    });
  });
});
