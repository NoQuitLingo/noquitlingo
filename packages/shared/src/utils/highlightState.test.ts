import { describe, expect, it } from "vitest";

import { buildEffectiveHighlightSets } from "./highlightState";

describe("buildEffectiveHighlightSets", () => {
  it("applies mastery suppression and unfamiliar precedence", () => {
    const result = buildEffectiveHighlightSets({
      schema_version: 3,
      learning_language: "en",
      revision: "v3:sha256:test",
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

  it("preserves one-character canonical identities", () => {
    const result = buildEffectiveHighlightSets({
      schema_version: 3,
      learning_language: "en",
      revision: "v3:sha256:short",
      generated_at: "2026-08-08T00:00:00Z",
      wordbook: { words: ["a", "i"], phrases: [] },
      unfamiliar: { words: ["a"], phrases: [] },
      mastered: { words: ["i"], phrases: [] },
    });

    expect([...result.studyWordSet]).toEqual(["a"]);
    expect([...result.wordbookWordSet]).toEqual([]);
    expect([...result.masteredWordSet]).toEqual(["i"]);
  });
});
