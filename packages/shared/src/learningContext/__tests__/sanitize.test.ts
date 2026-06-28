import { describe, expect, it } from "vitest";

import { sanitizeLearningContextValueWithStats } from "../sanitize";

describe("sanitizeLearningContextValue", () => {
  it("drops unsafe keys and non-json values", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    const result = sanitizeLearningContextValueWithStats({
      ok: "safe",
      access_token: "secret",
      nested: {
        rawHtml: "<b>unsafe</b>",
        value: 1,
        fn: () => "no",
        symbol: Symbol("no"),
        circular,
      },
    });

    expect(result.value).toEqual({
      ok: "safe",
      nested: {
        value: 1,
        circular: {},
      },
    });
    expect(result.droppedFieldCount).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(result.value).toLowerCase()).not.toContain("token");
    expect(JSON.stringify(result.value).toLowerCase()).not.toContain("rawhtml");
  });

  it("truncates large strings", () => {
    const result = sanitizeLearningContextValueWithStats(
      {
        text: "x".repeat(20),
      },
      {
        limits: {
          textFieldChars: 6,
        },
      },
    );

    expect(result.value).toEqual({ text: "xxxxx…" });
  });
});
