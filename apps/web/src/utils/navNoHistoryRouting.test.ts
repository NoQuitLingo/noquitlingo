import { describe, expect, it } from "vitest";

import {
  getNoHistoryPrimaryPath,
  getNoHistoryQuickPath,
  parseDiscoverSourceType,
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

  it("routes quick podcast card to podcast search", () => {
    expect(getNoHistoryQuickPath("podcast")).toBe(
      "/podcast/search?from=nav&collection=podcast",
    );
  });

  it("parses allowed discover source type values", () => {
    expect(parseDiscoverSourceType("reading")).toBe("reading");
    expect(parseDiscoverSourceType("podcast")).toBe("podcast");
    expect(parseDiscoverSourceType("audiobook")).toBe("audiobook");
  });

  it("falls back to all for unsupported discover source type", () => {
    expect(parseDiscoverSourceType("unknown")).toBe("all");
    expect(parseDiscoverSourceType(null)).toBe("all");
  });
});
