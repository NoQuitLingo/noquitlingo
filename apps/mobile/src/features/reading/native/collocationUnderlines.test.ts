import { describe, expect, it } from "vitest";
import { layoutCollocationUnderlines } from "./collocationUnderlines";

describe("layoutCollocationUnderlines", () => {
  it("paints one pixel-aligned bar across uneven token bottoms, but not across wraps or occurrences", () => {
    // Row-local ink boxes, in source order. The gap before the italic word
    // is a tappable space; it doesn't need its own measured or painted box.
    const rect = (group: number, x: number, y: number, width: number) => ({
      group,
      x,
      y,
      width,
      height: 22,
    });
    expect(
      layoutCollocationUnderlines(
        [
          rect(0, 14.1, 3, 25),
          rect(0, 45, 3.6, 32.3),
          rect(0, 6, 38, 20),
          rect(0, 30, 38, 14),
          rect(14, 68, 38, 24),
        ],
        2.5,
        1.5,
      ),
    ).toEqual([
      { left: 14, top: 24, width: 63.2, height: 1.6 },
      { left: 6, top: 58.4, width: 38, height: 1.6 },
      { left: 68, top: 58.4, width: 24, height: 1.6 },
    ]);
  });
});
