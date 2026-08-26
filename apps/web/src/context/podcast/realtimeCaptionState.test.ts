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
    expect(second.recentSegments).toEqual([]);
  });

  it("commits done text to the short caption buffer", () => {
    const withPartial = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "delta",
      delta: "hello",
    });

    const done = reduceLiveCaptionState(withPartial, {
      type: "done",
      text: "hello world",
    });

    expect(done.partialText).toBe("");
    expect(done.recentSegments).toEqual(["hello world"]);
  });

  it("clears the caption buffer after seek", () => {
    const done = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "done",
      text: "first sentence",
    });

    const cleared = reduceLiveCaptionState(done, { type: "clear-partial" });

    expect(cleared.recentSegments).toEqual([]);
    expect(cleared.partialText).toBe("");
  });

  it("keeps only the most recent completed caption segments", () => {
    const state = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "delta",
      delta: "first sentence. second sentence. third sentence.",
    });

    expect(state.recentSegments).toEqual([
      "second sentence.",
      "third sentence.",
    ]);
    expect(state.partialText).toBe("");
  });

  it("limits partial caption growth when no final segment arrives", () => {
    const state = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "delta",
      delta: "word ".repeat(80),
    });

    expect(state.partialText.length).toBeLessThanOrEqual(180);
  });

  it("stores synchronized prepared transcript captions", () => {
    const state = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "prepared-sync",
      status: "synced",
      partialText: "current prepared caption",
      recentSegments: ["older caption", "previous caption"],
    });

    expect(state).toMatchObject({
      status: "synced",
      source: "prepared",
      partialText: "current prepared caption",
      recentSegments: ["older caption", "previous caption"],
    });
  });

  it("preserves state identity when the prepared caption has not changed", () => {
    const state = reduceLiveCaptionState(createInitialLiveCaptionState(), {
      type: "prepared-sync",
      status: "synced",
      partialText: "current prepared caption",
      recentSegments: ["previous caption"],
    });

    const unchanged = reduceLiveCaptionState(state, {
      type: "prepared-sync",
      status: "synced",
      partialText: "current prepared caption",
      recentSegments: ["previous caption"],
    });

    expect(unchanged).toBe(state);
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
