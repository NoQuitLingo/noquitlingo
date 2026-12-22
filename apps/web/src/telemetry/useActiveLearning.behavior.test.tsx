import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActiveUseClock } from "@noquitlingo/shared/telemetry";
import {
  useActiveLearning,
  useAnalyticsStoppingPoint,
  useLearningAttempt,
} from "./useActiveLearning";
import { webUsageActivity } from "./invitationActivity";

vi.mock("../api/auth", () => ({
  getAuthSessionScope: () => "scope-a",
  subscribeAuthSessionScope: () => () => {},
  captureLocalAdmissionGuard: () => () => true,
}));
let release: (() => void) | undefined;
afterEach(() => {
  cleanup();
  release?.();
  release = undefined;
  webUsageActivity.setVisible(false);
  vi.restoreAllMocks();
});

it("waits for rendered readiness and counts real input with a conservative idle cap", () => {
  let now = 0;
  let active = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const clock = new ActiveUseClock(
    {
      counting: true,
      observeInterval: (window) => {
        active += window.foregroundActiveMs;
      },
      checkpoint() {},
    },
    () => true,
  );
  release = webUsageActivity.bind(clock);
  webUsageActivity.setVisible(true);
  function Reader({ ready }: { ready: boolean }) {
    useActiveLearning(ready, "reader-a");
    return <div>Reader</div>;
  }
  const view = render(<Reader ready={false} />);
  expect(webUsageActivity.stoppingPoint().learning).toBe(false);
  now = 20_000;
  view.rerender(<Reader ready />);
  now = 45_000;
  fireEvent.scroll(window); // Programmatic restore cannot extend the lease.
  now = 65_000;
  fireEvent.wheel(window);
  expect(active).toBe(30_000);
  now = 70_000;
  view.unmount();
  expect(active).toBe(35_000);
});

it("registers a natural stopping point only for a settled mounted surface", () => {
  function Home({ ready }: { ready: boolean }) {
    useAnalyticsStoppingPoint(ready);
    return <div>Home</div>;
  }
  const view = render(<Home ready={false} />);
  expect(webUsageActivity.stoppingPoint().naturalStop).toBe(false);
  view.rerender(<Home ready />);
  expect(webUsageActivity.stoppingPoint().naturalStop).toBe(true);
  view.unmount();
  expect(webUsageActivity.stoppingPoint().naturalStop).toBe(false);
});

it("never applies an old or mismatched accepted completion to the current entry", () => {
  const completed = [vi.fn(), vi.fn()];
  let next = 0;
  vi.spyOn(webUsageActivity, "beginAttempt").mockImplementation(() => ({
    ready: vi.fn(),
    complete: completed[next++],
    dispose: vi.fn(),
  }));
  let complete: (identity: unknown) => void = () => {};
  function Study({ identity }: { identity: string }) {
    complete = useLearningAttempt("study", identity);
    return null;
  }
  const view = render(<Study identity="a" />);
  const old = complete;
  view.rerender(<Study identity="b" />);
  old("a");
  old("b");
  complete("a");
  expect(completed[0]).not.toHaveBeenCalled();
  expect(completed[1]).not.toHaveBeenCalled();
  complete("b");
  expect(completed[1]).toHaveBeenCalledTimes(1);
  view.unmount();
  complete("b");
  expect(completed[1]).toHaveBeenCalledTimes(1);
});
