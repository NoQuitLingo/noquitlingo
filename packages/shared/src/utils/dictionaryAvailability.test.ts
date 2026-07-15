import { describe, expect, it } from "vitest";

import { normalizeDictionaryRuntimeState } from "./dictionaryAvailability";

describe("normalizeDictionaryRuntimeState", () => {
  it("preserves backend runtime states", () => {
    expect(normalizeDictionaryRuntimeState("invalid", [])).toBe("invalid");
    expect(normalizeDictionaryRuntimeState("unavailable", [])).toBe(
      "unavailable",
    );
  });

  it("derives a backward-compatible state when older backends omit runtime", () => {
    expect(
      normalizeDictionaryRuntimeState(undefined, [
        { status: "ready", capabilities: ["entry"] },
      ]),
    ).toBe("ready");
    expect(normalizeDictionaryRuntimeState(undefined, [])).toBe(
      "unconfigured",
    );
    expect(
      normalizeDictionaryRuntimeState(undefined, [
        { status: "ready", capabilities: ["entry"] },
        { status: "missing", capabilities: [] },
      ]),
    ).toBe("invalid");
    expect(
      normalizeDictionaryRuntimeState(undefined, [
        { status: "missing", capabilities: [] },
      ]),
    ).toBe("invalid");
  });
});
