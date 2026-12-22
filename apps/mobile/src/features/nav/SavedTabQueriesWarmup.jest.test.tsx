import React from "react";
import { Platform } from "react-native";
import { act, cleanupAsync, render } from "@testing-library/react-native";
import { SavedTabQueriesWarmup } from "./SavedTabQueriesWarmup";
import { SavedLibraryEntryWarmup } from "./SavedLibraryEntryWarmup";

jest.mock("./SavedLibraryEntryWarmup", () => ({
  SavedLibraryEntryWarmup: jest.fn(() => null),
}));

const mockWarmup = jest.fn();
const mockSwipeWarmup = jest.fn();
const mockReviewWarmup = jest.fn();
const mockCache = {};
const mockCalendar = {
  timezone: "UTC",
  dateKey: "2026-10-07",
  utcDateKey: "2026-10-07",
};
jest.mock("@noquitlingo/shared", () => ({
  usePerformanceStatsWarmup: (...args: unknown[]) => mockWarmup(...args),
  usePerformanceSwipeRangesWarmup: (...args: unknown[]) =>
    mockSwipeWarmup(...args),
  useReviewBrowseWarmup: (...args: unknown[]) => mockReviewWarmup(...args),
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
  mockSwipeWarmup.mockClear();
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
  jest.restoreAllMocks();
});

it("starts Library locally before Home is ready and defers Android Stats ranges to idle", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  const view = render(<SavedTabQueriesWarmup secondaryReady={false} />);
  expect(view.toJSON()).toBeNull();
  expect(mockWarmup).not.toHaveBeenCalled();
  expect(mockReviewWarmup).not.toHaveBeenCalled();
  expect(SavedLibraryEntryWarmup).toHaveBeenCalled();
  expect(globalThis.requestIdleCallback).not.toHaveBeenCalled();
  expect(mockSwipeWarmup).not.toHaveBeenCalled();
  await act(async () =>
    view.rerender(<SavedTabQueriesWarmup secondaryReady />),
  );
  expect(mockWarmup).not.toHaveBeenCalled();
  await act(async () =>
    runIdle({ didTimeout: false, timeRemaining: () => 10 }),
  );
  expect(view.toJSON()).toBeNull();
  expect(SavedLibraryEntryWarmup).toHaveBeenCalled();
  expect(mockSwipeWarmup).toHaveBeenCalledWith(mockWarmup.mock.calls[0][0]);
  expect(mockReviewWarmup).toHaveBeenCalledWith({
    cache: mockCache,
    browseView: "books",
  });
  expect(mockWarmup).toHaveBeenCalledWith(
    expect.objectContaining({
      cache: mockCache,
      calendar: mockCalendar,
      locale: "en-US",
    }),
    { prepareMissingReport: true },
  );
});

it("cancels unmounted Home's scheduled warmup", async () => {
  const view = render(<SavedTabQueriesWarmup />);
  await act(async () => view.unmount());
  expect(mockCancel).toHaveBeenCalledWith(42);
  expect(mockWarmup).not.toHaveBeenCalled();
  expect(mockReviewWarmup).not.toHaveBeenCalled();
  expect(SavedLibraryEntryWarmup).toHaveBeenCalled();
});

it("cancels a closed secondary gate without discarding the Library owner", async () => {
  const view = render(<SavedTabQueriesWarmup secondaryReady />);
  const cancelled = runIdle;
  await act(async () =>
    view.rerender(<SavedTabQueriesWarmup secondaryReady={false} />),
  );
  await act(async () =>
    cancelled({ didTimeout: false, timeRemaining: () => 10 }),
  );
  expect(mockWarmup).not.toHaveBeenCalled();
  expect(mockCancel).toHaveBeenCalledWith(42);
  expect(SavedLibraryEntryWarmup).toHaveBeenCalled();
  await act(async () =>
    view.rerender(<SavedTabQueriesWarmup secondaryReady />),
  );
  await act(async () =>
    runIdle({ didTimeout: false, timeRemaining: () => 10 }),
  );
  expect(mockWarmup).toHaveBeenCalled();
  mockWarmup.mockClear();
  await act(async () =>
    view.rerender(<SavedTabQueriesWarmup secondaryReady={false} />),
  );
  expect(mockWarmup).toHaveBeenCalled();
});
