import { describe, expect, it } from "vitest";

import {
  getNoHistoryPrimaryPath,
  getNoHistoryQuickPath,
} from "./navNoHistoryRouting";

describe("navNoHistoryRouting", () => {
  it("routes primary reading CTA to reading workspace", () => {
    expect(getNoHistoryPrimaryPath("reading")).toBe("/reading");
  });

  it("routes primary podcast CTA to podcast workspace", () => {
    expect(getNoHistoryPrimaryPath("podcast")).toBe(
      "/podcast?from=nav&collection=podcast",
    );
  });

  it("routes primary audiobook CTA to audiobook workspace", () => {
    expect(getNoHistoryPrimaryPath("audiobook")).toBe("/audiobook");
  });

  it("routes quick podcast card to podcast workspace", () => {
    expect(getNoHistoryQuickPath("podcast")).toBe(
      "/podcast?from=nav&collection=podcast",
    );
  });
});
