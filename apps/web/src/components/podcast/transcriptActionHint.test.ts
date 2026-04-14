import { beforeEach, describe, expect, it } from "vitest";

import {
  TRANSCRIPT_LONG_PRESS_HINT_KEY,
  dismissTranscriptLongPressHint,
  shouldShowTranscriptLongPressHint,
} from "./transcriptActionHint";

describe("transcriptActionHint", () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
      },
    });
  });

  it("shows the hint before dismissal", () => {
    expect(shouldShowTranscriptLongPressHint()).toBe(true);
  });

  it("persists dismissal in localStorage", () => {
    dismissTranscriptLongPressHint();

    expect(storage.get(TRANSCRIPT_LONG_PRESS_HINT_KEY)).toBe("1");
  });

  it("does not reshow the hint after dismissal", () => {
    dismissTranscriptLongPressHint();

    expect(shouldShowTranscriptLongPressHint()).toBe(false);
    expect(shouldShowTranscriptLongPressHint()).toBe(false);
  });
});
