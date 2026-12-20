// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { usePdfPagePaint } from "./usePdfPages";

it("keeps the preceding gap retryable when resuming on the last readable page", () => {
  const { result } = renderHook(() => usePdfPagePaint("two-pages", null, 1, 2));
  expect(result.current.recoveryIndex).toBe(1);

  act(() => {
    result.current.markPainted(1);
  });
  expect(result.current.readable).toBe(true);
  expect(result.current.recoveryIndex).toBe(0);
});
