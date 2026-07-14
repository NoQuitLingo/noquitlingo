import { describe, expect, it } from "vitest";

import { buildEffectiveHighlightSets } from "./highlightState";

describe("buildEffectiveHighlightSets", () => {
  it("applies mastery suppression and unfamiliar precedence", () => {
    const result = buildEffectiveHighlightSets({
      schema_version: 1,
      revision: "sha256:test",
      generated_at: "2026-07-14T00:00:00Z",
      wordbook: {
        words: ["Apple", "banana", "wordbook"],
        phrases: ["Take Care", "wordbook phrase"],
      },
      unfamiliar: {
        words: ["banana", "study"],
        phrases: ["take care", "study phrase"],
      },
      mastered: { words: ["apple"], phrases: [] },
    });

    expect([...result.studyWordSet]).toEqual(["banana", "study"]);
    expect([...result.wordbookWordSet]).toEqual(["wordbook"]);
    expect([...result.studyPhraseSet]).toEqual(["take care", "study phrase"]);
    expect([...result.wordbookPhraseSet]).toEqual(["wordbook phrase"]);
  });
});
