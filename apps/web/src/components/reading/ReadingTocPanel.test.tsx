import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";

import ReadingTocPanel, { resolveReadingTocItemAction } from "./ReadingTocPanel";

describe("ReadingTocPanel", () => {
  const toc = [
    {
      id: "part-1",
      title: "Part 1",
      children: [
        { id: "chapter-1", title: "Chapter 1", source_id: "epub:book:0" },
        { id: "chapter-2", title: "Chapter 2", source_id: "epub:book:1" },
      ],
    },
    { id: "appendix", title: "Appendix" },
  ];

  it("renders nested TOC items with current and unavailable states", () => {
    const html = renderToString(
      <ReadingTocPanel
        toc={toc}
        currentSourceId="epub:book:1"
        tocProgressBySourceId={{
          "epub:book:0": { status: "completed", progressPercent: 100 },
          "epub:book:1": { status: "in_progress", progressPercent: 45 },
        }}
        onClose={() => {}}
        onSelectSourceId={() => {}}
      />,
    );

    expect(html).toContain('data-testid="reading-toc-panel"');
    expect(html).toContain("Part 1");
    expect(html).toContain("Chapter 1");
    expect(html).toContain('data-depth="1"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("Done");
    expect(html).not.toContain("45%");
    expect(html).toContain("Unavailable");
  });

  it("resolves mapped, current, and unmapped click actions", () => {
    expect(
      resolveReadingTocItemAction(
        { id: "a", title: "A", source_id: "epub:book:2", fragment: "section" },
        "epub:book:1",
      ),
    ).toEqual({ type: "navigate", sourceId: "epub:book:2", fragment: "section" });
    expect(
      resolveReadingTocItemAction(
        { id: "b", title: "B", source_id: "epub:book:1", fragment: "intro" },
        "epub:book:1",
      ),
    ).toEqual({ type: "current", sourceId: "epub:book:1", fragment: "intro" });
    expect(resolveReadingTocItemAction({ id: "c", title: "C" }, "epub:book:1")).toBeNull();
  });
});
