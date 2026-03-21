import { describe, expect, it, vi } from "vitest";
import { navigateBackOr, navigateToAudiobookLibrary } from "./navigation";

describe("navigateBackOr", () => {
  it("navigates back when history idx > 0", () => {
    const navigate = vi.fn();
    const originalWindow = globalThis.window;

    Object.defineProperty(globalThis, "window", {
      value: {
        history: {
          state: { idx: 2 },
          length: 3,
        },
      },
      configurable: true,
    });

    navigateBackOr(navigate as never, "/nav");
    expect(navigate).toHaveBeenCalledWith(-1);

    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
    });
  });

  it("falls back when no back history", () => {
    const navigate = vi.fn();
    const originalWindow = globalThis.window;

    Object.defineProperty(globalThis, "window", {
      value: {
        history: {
          state: { idx: 0 },
          length: 1,
        },
      },
      configurable: true,
    });

    navigateBackOr(navigate as never, "/nav");
    expect(navigate).toHaveBeenCalledWith("/nav");

    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
    });
  });
});

describe("navigateToAudiobookLibrary", () => {
  it("replaces current history entry to avoid back-loop", () => {
    const navigate = vi.fn();

    navigateToAudiobookLibrary(navigate as never);

    expect(navigate).toHaveBeenCalledWith("/audiobook", { replace: true });
  });
});
