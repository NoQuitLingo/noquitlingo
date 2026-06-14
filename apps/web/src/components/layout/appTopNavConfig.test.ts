import { describe, expect, it } from "vitest";

import { APP_TOP_NAV_TABS } from "./appTopNavConfig";

describe("APP_TOP_NAV_TABS", () => {
  it("routes the Sources tab to the local source library page", () => {
    expect(APP_TOP_NAV_TABS.find((tab) => tab.id === "sources")?.path).toBe(
      "/sources",
    );
  });
});
