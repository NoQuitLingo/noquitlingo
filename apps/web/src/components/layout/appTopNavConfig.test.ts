import { describe, expect, it } from "vitest";

import { APP_TOP_NAV_TABS } from "./appTopNavConfig";

describe("APP_TOP_NAV_TABS", () => {
  it("routes the Library tab to the Books library", () => {
    expect(APP_TOP_NAV_TABS.find((tab) => tab.id === "library")?.path).toBe(
      "/library",
    );
  });
});
