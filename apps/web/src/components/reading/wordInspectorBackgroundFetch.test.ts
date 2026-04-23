import { describe, expect, it, vi } from "vitest";

import {
  scheduleWordInspectorBackgroundFetch,
  shouldStartWordInspectorBackgroundFetch,
} from "./wordInspectorBackgroundFetch";

describe("wordInspectorBackgroundFetch", () => {
  it("defers supplementary requests until after the current turn", () => {
    vi.useFakeTimers();
    const callback = vi.fn();

    scheduleWordInspectorBackgroundFetch(callback);

    expect(callback).not.toHaveBeenCalled();

    vi.runAllTimers();

    expect(callback).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("waits until dictionary inspection has settled before auto-fetching tabs", () => {
    expect(
      shouldStartWordInspectorBackgroundFetch({
        selectedWord: "diversify its sourcing",
        hasInspectorData: false,
        isInspecting: true,
        hasStarted: false,
      }),
    ).toBe(false);

    expect(
      shouldStartWordInspectorBackgroundFetch({
        selectedWord: "diversify its sourcing",
        hasInspectorData: false,
        isInspecting: false,
        hasStarted: false,
      }),
    ).toBe(false);

    expect(
      shouldStartWordInspectorBackgroundFetch({
        selectedWord: "diversify its sourcing",
        hasInspectorData: true,
        isInspecting: false,
        hasStarted: false,
      }),
    ).toBe(true);
  });
});
