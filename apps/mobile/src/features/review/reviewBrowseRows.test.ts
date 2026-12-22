import { describe, expect, it } from "vitest";
import type { ReviewWorkspaceUnit } from "@noquitlingo/api";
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

describe("Review source rows", () => {
  it("collapses twenty chapters by source identity, keeping loaded chapters virtualized when expanded", () => {
    const chapters = Array.from({ length: 20 }, (_, index) =>
      chapter("source-a", index),
    );
    const units = [...chapters, chapter("source-b", 0)];
    expect(reviewBrowseRows(units, [])).toMatchObject([
      { id: "book:source-a", entryCount: 260 },
      { id: "book:source-b", entryCount: 13 },
    ]);

    const open = reviewBrowseRows(units, ["book:source-a"]);
    expect(open).toHaveLength(22);
    expect(open[0]).toMatchObject({ id: "book:source-a", entryCount: 260 });
    expect(open[1]).toMatchObject({ kind: "unit", id: "source-a:0" });
    expect(open[20]).toMatchObject({
      kind: "unit",
      id: "source-a:19",
      lastInSource: true,
    });
    expect(open[21]).toMatchObject({ kind: "source", id: "book:source-b" });

    // Additional matching chapters update the existing book total.
    const next = reviewBrowseRows(
      [...units, chapter("source-a", 20)],
      ["book:source-a"],
    );
    expect(next.filter((row) => row.kind === "source")).toHaveLength(2);
    expect(next[0]).toMatchObject({ id: "book:source-a", entryCount: 273 });
    expect(next[20]).toMatchObject({ id: "source-a:19", lastInSource: false });
    expect(next[21]).toMatchObject({ id: "source-a:20", lastInSource: true });
  });

  it("keeps episodes in their channel even when channel titles match", () => {
    const episodes = [
      { ...chapter("podcast:1", 0), id: "episode:83" },
      { ...chapter("podcast:2", 0), id: "episode:82" },
      { ...chapter("podcast:1", 1), id: "episode:81" },
    ].map((unit) => ({
      ...unit,
      source_type: "podcast",
      source_title: "Same channel name",
    }));
    expect(reviewBrowseRows(episodes, ["podcast:1"])).toMatchObject([
      { kind: "source", id: "podcast:1", entryCount: 26 },
      { kind: "unit", id: "episode:83" },
      { kind: "unit", id: "episode:81", lastInSource: true },
      { kind: "source", id: "podcast:2", expanded: false },
    ]);
  });
});
