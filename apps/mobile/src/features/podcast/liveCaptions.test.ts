import { describe, expect, it } from "vitest";

import {
  createInitialMobileLiveCaptionState,
  getMobileLiveCaptionDisplay,
  reduceMobileLiveCaptionState,
} from "./liveCaptions";

describe("mobile live caption state", () => {
  it("turns the stage on when listening starts", () => {
    const state = reduceMobileLiveCaptionState(
      createInitialMobileLiveCaptionState(),
      { type: "status", status: "listening" },
    );

    expect(state.status).toBe("listening");
    expect(state.stageVisible).toBe(true);
  });

  it("keeps recent final captions separate from partial text", () => {
    const state = reduceMobileLiveCaptionState(
      reduceMobileLiveCaptionState(createInitialMobileLiveCaptionState(), {
        type: "done",
        text: "The previous sentence.",
      }),
      { type: "delta", delta: "current" },
    );

    expect(state.recentSegments).toEqual(["The previous sentence."]);
    expect(state.partialText).toBe("current");
  });

  it("accumulates realtime deltas and ignores empty keepalive deltas", () => {
    const state = [
      { type: "status" as const, status: "listening" as const },
      { type: "delta" as const, delta: "The first" },
      { type: "delta" as const, delta: " sentence" },
      { type: "delta" as const, delta: "" },
    ].reduce(
      reduceMobileLiveCaptionState,
      createInitialMobileLiveCaptionState(),
    );

    expect(state.status).toBe("listening");
    expect(state.stageVisible).toBe(true);
    expect(state.partialText).toBe("The first sentence");
  });

  it("promotes completed caption segments while keeping trailing partial text", () => {
    const state = reduceMobileLiveCaptionState(
      createInitialMobileLiveCaptionState(),
      {
        type: "delta",
        delta: "First sentence. Second sentence. trailing words",
      },
    );

    expect(state.status).toBe("listening");
    expect(state.stageVisible).toBe(true);
    expect(state.recentSegments).toEqual([
      "First sentence.",
      "Second sentence.",
    ]);
    expect(state.partialText).toBe("trailing words");
  });

  it("replaces revised completed captions instead of stacking duplicates", () => {
    const state = [
      { type: "status" as const, status: "listening" as const },
      { type: "delta" as const, delta: "So firstly Okay, yeah." },
      {
        type: "delta" as const,
        delta: "So firstly uh students have Okay, yeah.",
      },
      {
        type: "delta" as const,
        delta: "So firstly uh students have a lot of um.",
      },
    ].reduce(
      reduceMobileLiveCaptionState,
      createInitialMobileLiveCaptionState(),
    );

    expect(state.recentSegments).toEqual([
      "So firstly uh students have a lot of um.",
    ]);
    expect(state.partialText).toBe("");
  });

  it("uses cumulative partial updates as replacements when ASR revises text", () => {
    const state = [
      { type: "status" as const, status: "listening" as const },
      { type: "delta" as const, delta: "So firstly Okay" },
      {
        type: "delta" as const,
        delta: "So firstly uh students have Okay",
      },
    ].reduce(
      reduceMobileLiveCaptionState,
      createInitialMobileLiveCaptionState(),
    );

    expect(state.partialText).toBe("So firstly uh students have Okay");
    expect(state.recentSegments).toEqual([]);
  });

  it("keeps short completed captions dynamically instead of using a fixed sentence count", () => {
    const captions = Array.from(
      { length: 12 },
      (_, index) => `Line ${index + 1}.`,
    );
    const state = reduceMobileLiveCaptionState(
      createInitialMobileLiveCaptionState(),
      {
        type: "delta",
        delta: captions.join(" "),
      },
    );

    expect(state.recentSegments).toEqual(captions);
    expect(state.partialText).toBe("");
  });

  it("does not discard completed captions before the viewport clips overflow", () => {
    const captions = Array.from(
      { length: 8 },
      (_, index) =>
        `Line ${index + 1} ${"caption words ".repeat(24)}ends.`,
    );
    const state = reduceMobileLiveCaptionState(
      createInitialMobileLiveCaptionState(),
      {
        type: "delta",
        delta: captions.join(" "),
      },
    );

    expect(state.recentSegments).toEqual(captions);
    expect(state.partialText).toBe("");
  });

  it("limits partial caption growth when no completed segment arrives", () => {
    const state = reduceMobileLiveCaptionState(
      createInitialMobileLiveCaptionState(),
      { type: "delta", delta: "word ".repeat(80) },
    );

    expect(state.partialText.length).toBeLessThanOrEqual(180);
  });

  it("keeps the stage visible after done when completed text is available", () => {
    const state = reduceMobileLiveCaptionState(
      reduceMobileLiveCaptionState(createInitialMobileLiveCaptionState(), {
        type: "status",
        status: "listening",
      }),
      { type: "done", text: "Final line." },
    );

    expect(state.status).toBe("idle");
    expect(state.stageVisible).toBe(true);
    expect(state.partialText).toBe("");
    expect(state.recentSegments).toEqual(["Final line."]);
  });

  it("uses latest completed caption as the current display fallback", () => {
    const display = getMobileLiveCaptionDisplay({
      ...createInitialMobileLiveCaptionState(),
      recentSegments: ["Older line.", "Latest line."],
    });

    expect(display.contextSegments).toEqual(["Older line."]);
    expect(display.currentCaption).toBe("Latest line.");
  });

  it("shows unavailable state without enabling the stage", () => {
    const state = reduceMobileLiveCaptionState(
      createInitialMobileLiveCaptionState(),
      {
        type: "unavailable",
        message: "Live CC requires a playable audio source.",
      },
    );

    expect(state.status).toBe("unavailable");
    expect(state.stageVisible).toBe(false);
    expect(state.error).toBe("Live CC requires a playable audio source.");
  });

  it("clears caption text after seeking without closing the active stage", () => {
    const state = reduceMobileLiveCaptionState(
      reduceMobileLiveCaptionState(
        reduceMobileLiveCaptionState(createInitialMobileLiveCaptionState(), {
          type: "status",
          status: "listening",
        }),
        { type: "delta", delta: "Before seek" },
      ),
      { type: "clear-partial" },
    );

    expect(state.status).toBe("listening");
    expect(state.stageVisible).toBe(true);
    expect(state.partialText).toBe("");
    expect(state.recentSegments).toEqual([]);
  });
});
