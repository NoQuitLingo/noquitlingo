import { describe, expect, it } from "vitest";

import {
  createInitialLiveCaptionState,
  reduceLiveCaptionState,
} from "./realtimeCaptionState";

describe("realtimeCaptionState", () => {
  it("accumulates partial deltas", () => {
    const first = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "delta",
      delta: "hello ",
    });
    const second = reduceLiveCaptionState(first, {
      type: "delta",
      delta: "world",
    });

    expect(second.partialText).toBe("hello world");
  });

  it("commits done text and clears partial text", () => {
    const withPartial = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "delta",
      delta: "hello",
    });

    const done = reduceLiveCaptionState(withPartial, {
      type: "done",
      text: "hello world",
    });

    expect(done.partialText).toBe("");
    expect(done.finalText).toBe("hello world");
  });

  it("keeps final text when clearing only partial text after seek", () => {
    const done = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "done",
      text: "first sentence",
    });

    const cleared = reduceLiveCaptionState(done, { type: "clear-partial" });

    expect(cleared.finalText).toBe("first sentence");
    expect(cleared.partialText).toBe("");
  });

  it("sets error state", () => {
    const state = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "error",
      message: "Realtime caption server unavailable.",
    });

    expect(state.status).toBe("error");
    expect(state.error).toBe("Realtime caption server unavailable.");
  });
});
