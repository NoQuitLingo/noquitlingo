import { describe, expect, it } from "vitest";
import type { ReviewWorkspaceUnit } from "@lumoralingo/api";
import { reviewBrowseRows } from "./reviewBrowseRows";

function chapter(sourceId: string, index: number): ReviewWorkspaceUnit {
  return {
    id: `${sourceId}:${index}`,
    source_id: sourceId,
    source_title: "Same book title",
    title: `Chapter ${index + 1}`,
    source_type: "epub",
    material_status: "canonical",
    unit_index: index,
    cover_url: null,
    revision: "revision",
    entry_count: 13,
    eligible_task_count: 0,
    preview: "Chapter context",
  };
}

describe("Review book rows", () => {
  it("collapses twenty chapters by source identity, keeping loaded chapters virtualized when expanded", () => {
    const chapters = Array.from({ length: 20 }, (_, index) =>
      chapter("source-a", index),
    );
    const units = [...chapters, chapter("source-b", 0)];
    expect(reviewBrowseRows(units, "reading", [])).toMatchObject([
      { id: "book:source-a", entryCount: 260 },
      { id: "book:source-b", entryCount: 13 },
    ]);

    const open = reviewBrowseRows(units, "reading", ["book:source-a"]);
    expect(open).toHaveLength(22);
    expect(open[0]).toMatchObject({ id: "book:source-a", entryCount: 260 });
    expect(open[1]).toMatchObject({ kind: "unit", id: "source-a:0" });
    expect(open[20]).toMatchObject({
      kind: "unit",
      id: "source-a:19",
      lastInBook: true,
    });
    expect(open[21]).toMatchObject({ kind: "book", id: "book:source-b" });

    // Additional matching chapters update the existing book total.
    const next = reviewBrowseRows(
      [...units, chapter("source-a", 20)],
      "reading",
      ["book:source-a"],
    );
    expect(next.filter((row) => row.kind === "book")).toHaveLength(2);
    expect(next[0]).toMatchObject({ id: "book:source-a", entryCount: 273 });
    expect(next[20]).toMatchObject({ id: "source-a:19", lastInBook: false });
    expect(next[21]).toMatchObject({ id: "source-a:20", lastInBook: true });
  });

  it("leaves Podcast episodes ungrouped and in their original order", () => {
    const episodes = [chapter("feed", 0), chapter("feed", 1)];
    expect(reviewBrowseRows(episodes, "podcast", [])).toEqual([
      {
        kind: "unit",
        id: "feed:0",
        unit: episodes[0],
        grouped: false,
        lastInBook: true,
      },
      {
        kind: "unit",
        id: "feed:1",
        unit: episodes[1],
        grouped: false,
        lastInBook: true,
      },
    ]);
  });
});
