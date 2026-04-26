import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("Podcast detail performance", () => {
  it("does not subscribe the feed list screen to high-frequency playback progress", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../app/podcast/[id].tsx"),
      "utf8",
    );

    expect(source).not.toContain("selectProgress");
    expect(source).not.toContain("currentPositionSeconds=");
    expect(source).not.toContain("currentDurationSeconds=");
  });
});
