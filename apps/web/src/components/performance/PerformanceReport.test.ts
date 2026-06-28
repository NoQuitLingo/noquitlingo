import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

describe("PerformanceReport", () => {
  it("does not render a Visual Reading summary panel on the Stats page", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "PerformanceReport.tsx"),
      "utf8",
    );

    expect(source).not.toContain('title="Visual Reading"');
  });

  it("does not render the Problem Distribution panel on the Stats page", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "PerformanceReport.tsx"),
      "utf8",
    );

    expect(source).not.toContain('title="Problem Distribution"');
  });

  it("keeps stats section headers icon-free and Export icon-only", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "PerformanceReport.tsx"),
      "utf8",
    );

    expect(source).not.toContain('title="Learning Trends"\n                  icon=');
    expect(source).not.toContain('title="Learning Activity" icon=');
    expect(source).not.toContain('title="Podcast Listening Ranking" icon=');
    expect(source).toContain('aria-label="Export Learning Trends"');
    expect(source).not.toContain("Export\n                    </button>");
  });
});
