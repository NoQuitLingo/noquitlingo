import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("PodcastDetailView progress filter", () => {
  it("exposes all, unfinished, and finished filter controls", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "PodcastDetailView.tsx"),
      "utf8",
    );

    expect(source).toContain('"Unfinished"');
    expect(source).toContain('"Finished"');
    expect(source).toContain("progressFilter");
  });
});
