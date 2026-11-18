import { describe, expect, it } from "vitest";
import { resolveReadingTocItemAction } from "./ReadingTocPanel";

describe("ReadingTocPanel", () => {
  it("resolves mapped, current, and unmapped click actions", () => {
    expect(
      resolveReadingTocItemAction(
        { id: "a", title: "A", source_id: "epub:book:2", fragment: "section" },
        "epub:book:1",
      ),
    ).toEqual({
      type: "navigate",
      sourceId: "epub:book:2",
      fragment: "section",
    });
    expect(
      resolveReadingTocItemAction(
        { id: "b", title: "B", source_id: "epub:book:1", fragment: "intro" },
        "epub:book:1",
      ),
    ).toEqual({ type: "current", sourceId: "epub:book:1", fragment: "intro" });
    expect(
      resolveReadingTocItemAction({ id: "c", title: "C" }, "epub:book:1"),
    ).toBeNull();
  });
});
