import React from "react";
import { act, cleanupAsync, render } from "@testing-library/react-native";
import { SavedTabQueriesWarmup } from "./SavedTabQueriesWarmup";
import { SavedLibraryEntryWarmup } from "./SavedLibraryEntryWarmup";

jest.mock("./SavedLibraryEntryWarmup", () => ({
  SavedLibraryEntryWarmup: jest.fn(() => null),
}));

const mockWarmup = jest.fn();
const mockReviewWarmup = jest.fn();
const mockCache = {};
const mockCalendar = {
  timezone: "UTC",
  dateKey: "2026-10-07",
  utcDateKey: "2026-10-07",
};
jest.mock("@lumoralingo/shared", () => ({
  usePerformanceStatsWarmup: (...args: unknown[]) => mockWarmup(...args),
  useReviewHubWarmup: (...args: unknown[]) => mockReviewWarmup(...args),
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
  mockReviewWarmup.mockClear();
  jest.mocked(SavedLibraryEntryWarmup).mockClear();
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
  const view = render(<SavedTabQueriesWarmup />);
  expect(view.toJSON()).toBeNull();
  expect(mockWarmup).not.toHaveBeenCalled();
  expect(mockReviewWarmup).not.toHaveBeenCalled();
  expect(SavedLibraryEntryWarmup).not.toHaveBeenCalled();
  await act(async () =>
    runIdle({ didTimeout: false, timeRemaining: () => 10 }),
  );
  expect(view.toJSON()).toBeNull();
  expect(SavedLibraryEntryWarmup).toHaveBeenCalled();
  expect(mockReviewWarmup).toHaveBeenCalledWith(
    expect.objectContaining({ cache: mockCache, locale: "en-US" }),
  );
  expect(mockWarmup).toHaveBeenCalledWith(
    expect.objectContaining({
      cache: mockCache,
      calendar: mockCalendar,
      locale: "en-US",
    }),
  );
});

it("cancels unmounted Home's scheduled warmup", async () => {
  const view = render(<SavedTabQueriesWarmup />);
  await act(async () => view.unmount());
  expect(mockCancel).toHaveBeenCalledWith(42);
  expect(mockWarmup).not.toHaveBeenCalled();
  expect(mockReviewWarmup).not.toHaveBeenCalled();
  expect(SavedLibraryEntryWarmup).not.toHaveBeenCalled();
});
