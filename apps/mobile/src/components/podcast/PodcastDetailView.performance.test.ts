import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("PodcastDetailView list performance", () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "PodcastDetailView.tsx"),
    "utf8",
  );

  it("lets the shared cover owner resolve artwork without a parallel native request", () => {
    expect(source).toContain("<PodcastArtworkImage");
    expect(source).not.toContain("eagerCredentialFreeFallback");
  });
});
