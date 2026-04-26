import { describe, expect, it } from "vitest";

import {
  SENTENCE_INSPECTOR_STAGES,
  getSentenceInspectorType,
} from "./sentenceInspectorConfig";

describe("sentence inspector config", () => {
  it("matches the web three-stage explanation flow", () => {
    expect(SENTENCE_INSPECTOR_STAGES).toEqual([1, 2, 3]);
  });

  it("uses unclear_choice when available and falls back to both", () => {
    expect(getSentenceInspectorType("grammar")).toBe("grammar");
    expect(getSentenceInspectorType(undefined)).toBe("both");
    expect(getSentenceInspectorType(" ")).toBe("both");
  });
});
