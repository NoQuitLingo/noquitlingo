import { describe, expect, it } from "vitest";

import { resolveSentenceStudyInitialIndex } from "./progressSync";

describe("resolveSentenceStudyInitialIndex", () => {
  it("uses sentence content progress before learning-history progress", () => {
    expect(
      resolveSentenceStudyInitialIndex({
        totalSentences: 20,
        learningProgressIndex: 12,
        contentProgress: {
          source_type: "epub",
          source_id: "epub:book:0",
          anchor: { kind: "sentence", index: 4 },
          updated_at: "2026-04-30T00:00:00Z",
        },
      }),
    ).toBe(4);
  });

  it("falls back to learning-history progress when no content anchor exists", () => {
    expect(
      resolveSentenceStudyInitialIndex({
        totalSentences: 20,
        learningProgressIndex: 8,
        contentProgress: {
          source_type: "epub",
          source_id: "epub:book:0",
          anchor: null,
          updated_at: null,
        },
      }),
    ).toBe(8);
  });

  it("ignores non-sentence anchors and clamps out-of-range indexes", () => {
    expect(
      resolveSentenceStudyInitialIndex({
        totalSentences: 20,
        learningProgressIndex: 30,
        contentProgress: {
          source_type: "epub",
          source_id: "epub:book:0",
          anchor: { kind: "page", index: 4 },
          updated_at: "2026-04-30T00:00:00Z",
        },
      }),
    ).toBe(19);
  });
});
