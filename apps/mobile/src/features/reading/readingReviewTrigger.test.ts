import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("article review floating trigger", () => {
  it("does not dim the whole card while the native review sheet opens", () => {
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../app/reading/[id].tsx",
      ),
      "utf8",
    );
    const triggerStart = source.indexOf(
      'accessibilityLabel="Open article review drawer"',
    );
    const triggerEnd = source.indexOf("</TouchableOpacity>", triggerStart);
    const triggerSource = source.slice(triggerStart, triggerEnd);

    expect(triggerStart).toBeGreaterThanOrEqual(0);
    expect(triggerEnd).toBeGreaterThan(triggerStart);
    expect(triggerSource).toContain("activeOpacity={1}");
    expect(triggerSource).toContain("setReviewSheetVisible(true)");
  });
});
