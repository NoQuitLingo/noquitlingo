import React from "react";
import { act, cleanupAsync, render } from "@testing-library/react-native";
import { PerformanceStatsWarmup } from "./PerformanceStatsWarmup";

const mockWarmup = jest.fn();
const mockCache = {};
const mockCalendar = {
  timezone: "UTC",
  dateKey: "2026-10-07",
  utcDateKey: "2026-10-07",
};
jest.mock("@lumoralingo/shared", () => ({
  usePerformanceStatsWarmup: (...args: unknown[]) => mockWarmup(...args),
  useStatisticsCalendar: () => mockCalendar,
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));

const originalIdle = globalThis.requestIdleCallback;
const originalCancel = globalThis.cancelIdleCallback;
let runIdle: IdleRequestCallback;
const mockCancel = jest.fn();
beforeEach(() => {
  mockWarmup.mockClear();
  mockCancel.mockClear();
  globalThis.requestIdleCallback = jest.fn((callback) => {
    runIdle = callback;
    return 42;
  });
  globalThis.cancelIdleCallback = mockCancel;
});
afterEach(async () => {
  await cleanupAsync();
  globalThis.requestIdleCallback = originalIdle;
  globalThis.cancelIdleCallback = originalCancel;
});

it("does no work or rendering until the idle callback and uses saved-data observers", async () => {
  const view = render(<PerformanceStatsWarmup />);
  expect(view.toJSON()).toBeNull();
  expect(mockWarmup).not.toHaveBeenCalled();
  await act(async () =>
    runIdle({ didTimeout: false, timeRemaining: () => 10 }),
  );
  expect(view.toJSON()).toBeNull();
  expect(mockWarmup).toHaveBeenCalledWith(
    expect.objectContaining({
      cache: mockCache,
      calendar: mockCalendar,
      locale: "en-US",
    }),
  );
});

it("cancels unmounted Home's scheduled warmup", async () => {
  const view = render(<PerformanceStatsWarmup />);
  await act(async () => view.unmount());
  expect(mockCancel).toHaveBeenCalledWith(42);
  expect(mockWarmup).not.toHaveBeenCalled();
});
