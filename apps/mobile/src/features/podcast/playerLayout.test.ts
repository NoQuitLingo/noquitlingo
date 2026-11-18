import { describe, expect, it } from "vitest";

import {
  getPodcastCoverCornerRadius,
  getPodcastPlayerArtworkSize,
} from "./playerLayout";

describe("getPodcastCoverCornerRadius", () => {
  it.each([
    { side: 50, ratio: 12 / 50, radius: 12 },
    { side: 56, ratio: 11.25 / 44, radius: 14.3181818182 },
    { side: 44, ratio: 12 / 64, radius: 8.25 },
  ])(
    "matches registered cover corners at $side pt",
    ({ side, ratio, radius }) => {
      expect(
        getPodcastCoverCornerRadius(
          { width: side, height: side },
          { circular: false, cornerRadiusRatio: ratio },
          "mini",
        ),
      ).toBeCloseTo(radius);
    },
  );

  it("matches the full image face and retains legacy mini shapes", () => {
    const bounds = { width: 40, height: 50 };
    // The full frame has a 20pt token radius and a 1pt decorative border.
    expect(
      getPodcastCoverCornerRadius(bounds, { circular: false }, "full"),
    ).toBe(19);
    expect(
      getPodcastCoverCornerRadius(bounds, { circular: false }, "mini"),
    ).toBe(6);
    expect(
      getPodcastCoverCornerRadius(bounds, { circular: true }, "mini"),
    ).toBe(20);
  });
});

describe("getPodcastPlayerArtworkSize", () => {
  it("uses the vertical room freed by the compact action row on tall phones", () => {
    expect(
      getPodcastPlayerArtworkSize({
        width: 390,
        height: 844,
      }),
    ).toBe(320);
  });

  it("stays bounded by the available width and short-screen height", () => {
    expect(
      getPodcastPlayerArtworkSize({
        width: 320,
        height: 844,
      }),
    ).toBe(256);
    expect(
      getPodcastPlayerArtworkSize({
        width: 375,
        height: 667,
      }),
    ).toBe(253);
  });
});
