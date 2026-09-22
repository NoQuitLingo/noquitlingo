import { describe, expect, it } from "vitest";

import { APP_TOP_NAV_TABS } from "./appTopNavConfig";

describe("APP_TOP_NAV_TABS", () => {
  it("places Podcasts immediately after Library as a top-level route", () => {
    expect(APP_TOP_NAV_TABS.map((tab) => [tab.id, tab.path])).toEqual([
      ["home", null],
      ["library", "/library"],
      ["podcast", "/podcast"],
      ["review", "/review"],
      ["stats", "/performance"],
      ["settings", "/settings"],
    ]);
  });
});
