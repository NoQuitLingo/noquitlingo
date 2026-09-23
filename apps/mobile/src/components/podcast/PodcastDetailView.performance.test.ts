import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("PodcastDetailView list performance", () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "PodcastDetailView.tsx"),
    "utf8",
  );

  it("uses memoized episode rows and a stable renderItem", () => {
    expect(source).toContain("memo(");
    expect(source).toContain("const renderEpisodeItem = useCallback");
    expect(source).not.toContain("renderItem={({ item }) =>");
  });

  it("lets the shared cover owner resolve artwork without a parallel native request", () => {
    expect(source).toContain("<PodcastArtworkImage");
    expect(source).not.toContain("eagerCredentialFreeFallback");
  });

  it("keeps repeated row controls out of native SVG subtrees", () => {
    expect(source).not.toContain('from "react-native-svg"');
    expect(source).not.toContain("PodcastRowIcon");
    expect(source).toContain('isFinished ? "✓" : "▶"');
    expect(source).toContain("＋");
    expect(source).toContain("↓");
  });
});
