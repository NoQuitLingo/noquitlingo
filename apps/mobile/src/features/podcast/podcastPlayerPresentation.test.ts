import { describe, expect, it } from "vitest";

import { getPodcastPlayerPresentation } from "./podcastPlayerPresentation";

describe("podcast player presentation", () => {
  it("keeps iOS controls in the view-controller hierarchy and reveals Home before returning", () => {
    expect(getPodcastPlayerPresentation("ios")).toEqual({
      presentation: "card",
      navigateOnReturnStart: true,
    });
  });

  it("preserves Android transparent presentation and deferred return navigation", () => {
    expect(getPodcastPlayerPresentation("android")).toEqual({
      presentation: "transparentModal",
      navigateOnReturnStart: false,
    });
  });
});
