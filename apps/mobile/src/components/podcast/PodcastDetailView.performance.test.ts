import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("PodcastDetailView list performance", () => {
  it("uses memoized episode rows and a stable renderItem", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "PodcastDetailView.tsx"),
      "utf8",
    );

    expect(source).toContain("memo(");
    expect(source).toContain("const renderEpisodeItem = useCallback");
    expect(source).not.toContain("renderItem={({ item }) =>");
  });
});
