import { describe, expect, it } from "vitest";

import { createTestI18nRuntime } from "./index";
import { pseudolocalizeMessage } from "./pseudolocale";

describe("pseudo locales", () => {
  it("expands visible copy without changing interpolation tokens", () => {
    const value = pseudolocalizeMessage("Hello {{name}}", "en-XA");

    expect(value).toContain("{{name}}");
    expect(value).toContain("Ħëŀŀø");
    expect(value.length).toBeGreaterThan("Hello {{name}}".length);
  });

  it("provides an RTL test locale", async () => {
    const runtime = await createTestI18nRuntime("ar-XB");

    expect(runtime.direction).toBe("rtl");
    expect(runtime.t("common:actions.retry")).toContain("Ţŕÿ åĝåïñ");
  });
});
