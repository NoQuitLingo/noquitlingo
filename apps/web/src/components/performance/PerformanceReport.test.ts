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
});
