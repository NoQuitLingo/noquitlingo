import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useIncreasingProgress } from "./useIncreasingProgress";

it("eases increases without animating corrections or the first value after a reset", () => {
  const { result, rerender } = renderHook<boolean, number | null>(
    useIncreasingProgress,
    { initialProps: 0.2 },
  );
  expect(result.current).toBe(false);

  for (const [value, shouldEase] of [
    [0.4, true],
    [0.4, true],
    [0.3, false],
    [null, false],
    [0.8, false],
  ] as const) {
    rerender(value);
    expect(result.current).toBe(shouldEase);
  }
});
