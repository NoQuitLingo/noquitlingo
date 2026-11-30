import { describe, expect, it } from "vitest";

import { getNormalPlayerPresentation } from "./normalPlayerPresentation";

describe("podcast player presentation", () => {
  it("keeps iOS controls in the view-controller hierarchy and reveals Home before returning", () => {
    expect(getNormalPlayerPresentation("ios")).toEqual({
      presentation: "card",
      navigateOnReturnStart: true,
    });
  });

  it("keeps Android transparent but commits Back before return motion", () => {
    expect(getNormalPlayerPresentation("android")).toEqual({
      presentation: "transparentModal",
      navigateOnReturnStart: true,
    });
  });
});
