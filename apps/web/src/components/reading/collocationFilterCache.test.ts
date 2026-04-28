import { describe, expect, it } from "vitest";

import type { Collocation } from "../content/types";
import { createCollocationFilterCache } from "./collocationFilterCache";

describe("createCollocationFilterCache", () => {
  it("reuses the filtered array while raw collocations and level are unchanged", () => {
    const raw: Collocation[] = [
      {
        text: "pick up",
        key_word: "pick",
        start_word_idx: 0,
        end_word_idx: 1,
        difficulty: 2,
      },
    ];
    const cache = createCollocationFilterCache();

    const first = cache.get("I pick up phrases.", raw, "core");
    const second = cache.get("I pick up phrases.", raw, "core");

    expect(second).toBe(first);
  });

  it("invalidates the cached array when display level changes", () => {
    const raw: Collocation[] = [
      {
        text: "pick up",
        key_word: "pick",
        start_word_idx: 0,
        end_word_idx: 1,
        difficulty: 3,
      },
    ];
    const cache = createCollocationFilterCache();

    const core = cache.get("I pick up phrases.", raw, "core");
    const full = cache.get("I pick up phrases.", raw, "full");

    expect(full).not.toBe(core);
  });
});
