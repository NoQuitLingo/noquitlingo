import { describe, expect, it } from "vitest";

import {
  shouldRenderPlayerBar,
  shouldReservePlayerNoticeClearance,
} from "./playerBarVisibility";

describe("playerBarVisibility", () => {
  it("hides player bar on auth routes", () => {
    expect(
      shouldRenderPlayerBar({
        pathname: "/login",
        hasEpisode: true,
        showMobileHub: false,
        isUnifiedPlayerRoute: false,
      }),
    ).toBe(false);

    expect(
      shouldRenderPlayerBar({
        pathname: "/register",
        hasEpisode: true,
        showMobileHub: false,
        isUnifiedPlayerRoute: false,
      }),
    ).toBe(false);
  });

  it("hides player bar on unified player route", () => {
    expect(
      shouldRenderPlayerBar({
        pathname: "/player/podcast/123",
        hasEpisode: true,
        showMobileHub: true,
        isUnifiedPlayerRoute: true,
      }),
    ).toBe(false);
  });

  it("renders player bar when playback or mobile hub is available", () => {
    expect(
      shouldRenderPlayerBar({
        pathname: "/nav",
        hasEpisode: true,
        showMobileHub: true,
        isUnifiedPlayerRoute: false,
      }),
    ).toBe(true);
  });

  it("reserves notice clearance only for a visible episode player", () => {
    expect(
      shouldReservePlayerNoticeClearance({
        hasEpisode: true,
        playerBarVisible: true,
      }),
    ).toBe(true);
    expect(
      shouldReservePlayerNoticeClearance({
        hasEpisode: false,
        playerBarVisible: true,
      }),
    ).toBe(false);
    expect(
      shouldReservePlayerNoticeClearance({
        hasEpisode: true,
        playerBarVisible: false,
      }),
    ).toBe(false);
  });
});
