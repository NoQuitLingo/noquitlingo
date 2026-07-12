import { describe, expect, it } from "vitest";

import { getPodcastPlayerArtworkSize } from "./playerLayout";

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
