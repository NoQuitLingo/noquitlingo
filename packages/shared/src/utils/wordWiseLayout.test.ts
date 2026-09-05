import { describe, expect, it } from "vitest";
import { layoutWordWiseHints } from "./wordWiseLayout";

describe("WordWise annotation lanes", () => {
  it("centers short hints under their targets without changing token widths", () => {
    const [hint] = layoutWordWiseHints(
      [
        {
          id: "a",
          term: "fragile",
          preferredWidth: 70,
          rects: [{ x: 90, y: 0, width: 50, height: 22 }],
        },
      ],
      300,
    );
    expect(hint.left + hint.width / 2).toBe(115);
    expect(hint.top).toBe(24);
  });
  it("keeps adjacent long hints inside distinct midpoint slots and the viewport", () => {
    const items = [0, 25, 60, 265].map((x, i) => ({
      id: String(i),
      term: "word",
      preferredWidth: 500,
      rects: [{ x, y: 0, width: 25, height: 22 }],
    }));
    const hints = layoutWordWiseHints(items, 290);
    hints.forEach((hint, i) => {
      expect(hint.left).toBeGreaterThanOrEqual(0);
      expect(hint.left + hint.width).toBeLessThanOrEqual(290);
      if (i)
        expect(hint.left).toBeGreaterThanOrEqual(
          hints[i - 1].left + hints[i - 1].width,
        );
    });
    const expanded = layoutWordWiseHints(items, 290, "1");
    expect(expanded[1]).toMatchObject({ left: 0, width: 290, active: true });
    expect(expanded[0]).toEqual(hints[0]);
  });
  it("anchors wrapped collocations to their last text fragment, not the sentence footer", () => {
    const [hint] = layoutWordWiseHints(
      [
        {
          id: "phrase",
          term: "takes off",
          preferredWidth: 60,
          rects: [
            { x: 240, y: 0, width: 60, height: 22 },
            { x: 0, y: 42, width: 50, height: 22 },
          ],
        },
      ],
      300,
    );
    expect(hint).toMatchObject({ top: 66, left: 0, width: 60 });
  });
  it("keeps repeated occurrences independent and ignores missing or invalid measurements", () => {
    const hints = layoutWordWiseHints(
      [
        {
          id: "one",
          term: "bank",
          rects: [{ x: 0, y: 0, width: 30, height: 22 }],
        },
        {
          id: "two",
          term: "bank",
          rects: [{ x: 120, y: 0, width: 30, height: 22 }],
        },
        { id: "missing", term: "bank", rects: [] },
        {
          id: "bad",
          term: "bank",
          rects: [{ x: NaN, y: 0, width: 30, height: 22 }],
        },
      ],
      300,
    );
    expect(hints.map((hint) => hint.id)).toEqual(["one", "two"]);
  });
});
