import { describe, expect, it } from "vitest";

import {
  getPodcastPlayerCollapseFallback,
  mobileRoutes,
} from "./routes";

describe("mobile podcast routes", () => {
  it("opens nav podcast sources inside the tab navigator", () => {
    expect(mobileRoutes.podcastFromNavSource()).toBe(
      "/(tabs)/podcast?from=nav&collection=podcast",
    );
  });

  it("keeps a deterministic return target for the full-screen player", () => {
    expect(mobileRoutes.podcastPlayer(42, "/podcast/7")).toEqual({
      pathname: "/podcast/player",
      params: {
        episodeId: "42",
        returnTo: "/podcast/7",
      },
    });
  });

  it("falls back to the podcast root when collapse has no reliable history", () => {
    expect(getPodcastPlayerCollapseFallback()).toBe("/podcast");
    expect(getPodcastPlayerCollapseFallback("/podcast/player")).toBe(
      "/podcast",
    );
    expect(getPodcastPlayerCollapseFallback("/podcast/7")).toBe("/podcast/7");
  });
});
