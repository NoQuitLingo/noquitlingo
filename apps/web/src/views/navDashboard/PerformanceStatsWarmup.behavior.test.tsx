import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PerformanceStatsWarmup } from "./PerformanceStatsWarmup";

const mocks = vi.hoisted(() => ({
  warmup: vi.fn(),
  cache: {},
  queryClient: {},
  calendar: { timezone: "UTC", dateKey: "2026-10-07" },
  request: vi.fn(),
}));
vi.mock("@lumoralingo/shared", () => ({
  usePerformanceStatsWarmup: mocks.warmup,
  useStatisticsCalendar: () => mocks.calendar,
}));
vi.mock("../../api/auth", () => ({ authFetch: mocks.request }));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => mocks.cache,
  getWebClientReadQueryClient: () => mocks.queryClient,
}));

let runIdle: IdleRequestCallback;
const cancelIdle = vi.fn();
beforeEach(() => {
  mocks.warmup.mockClear();
  cancelIdle.mockClear();
  vi.stubGlobal(
    "requestIdleCallback",
    vi.fn((callback: IdleRequestCallback) => {
      runIdle = callback;
      return 42;
    }),
  );
  vi.stubGlobal("cancelIdleCallback", cancelIdle);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("waits for idle and warms the Stats page's client without rendering UI", () => {
  const { container } = render(<PerformanceStatsWarmup />);
  expect(mocks.warmup).not.toHaveBeenCalled();
  expect(container).toBeEmptyDOMElement();
  act(() => runIdle({ didTimeout: false, timeRemaining: () => 10 }));
  expect(mocks.warmup).toHaveBeenCalledWith({
    cache: mocks.cache,
    queryClient: mocks.queryClient,
    request: mocks.request,
    calendar: mocks.calendar,
    locale: "en-US",
  });
  expect(container).toBeEmptyDOMElement();
});

it("cancels the scheduled work when Home unmounts before idle", () => {
  const view = render(<PerformanceStatsWarmup />);
  view.unmount();
  expect(cancelIdle).toHaveBeenCalledWith(42);
  expect(mocks.warmup).not.toHaveBeenCalled();
});
