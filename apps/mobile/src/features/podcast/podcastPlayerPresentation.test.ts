import { describe, expect, it } from "vitest";

import { getPodcastPlayerPresentation } from "./podcastPlayerPresentation";

describe("podcast player presentation", () => {
  it("keeps iOS controls in the view-controller hierarchy and reveals Home before returning", () => {
    expect(getPodcastPlayerPresentation("ios")).toEqual({
      presentation: "card",
      navigateOnReturnStart: true,
    });
  });

  it("keeps Android transparent but commits Back before return motion", () => {
    expect(getPodcastPlayerPresentation("android")).toEqual({
      presentation: "transparentModal",
      navigateOnReturnStart: true,
    });
  });
});
