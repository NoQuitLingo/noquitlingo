import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = () =>
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "screens/PodcastHomeScreen.tsx"),
    "utf8",
  );

describe("PodcastHomeScreen performance guardrails", () => {
  it("virtualizes the library subscription grid instead of mapping every feed", () => {
    const text = source();

    expect(text).toContain("data={sortedSubscriptions}");
    expect(text).not.toContain("sortedSubscriptions.map");
  });
});
