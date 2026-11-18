import React from "react";
import { Pressable, Text } from "react-native";
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { ActiveUseClock } from "@lumoralingo/shared/telemetry";
import {
  useActiveLearning,
  useAnalyticsStoppingPoint,
  useLearningAttempt,
} from "./useActiveLearning";
import { mobileUsageActivity } from "./invitationActivity";

let mockFocused = true;
jest.mock("expo-router", () => ({ useIsFocused: () => mockFocused }));
jest.mock("@lumoralingo/api", () => ({
  authService: { captureLocalAdmissionGuard: () => () => true },
}));
jest.mock("@lumoralingo/store", () => ({
  useAuthStore: (select: (state: { sessionScope: string }) => unknown) =>
    select({ sessionScope: "scope-a" }),
}));
let release: (() => void) | undefined;
beforeEach(() => {
  mockFocused = true;
  jest.useFakeTimers();
});
afterEach(() => {
  cleanup();
  release?.();
  release = undefined;
  mobileUsageActivity.setVisible(false);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("waits for readiness, uses real gestures, and stops counting a blurred retained screen", () => {
  let active = 0;
  release = mobileUsageActivity.bind(
    new ActiveUseClock(
      {
        counting: true,
        observeInterval: (window) => {
          active += window.foregroundActiveMs;
        },
        checkpoint() {},
      },
      () => true,
    ),
  );
  mobileUsageActivity.setVisible(true);
  function Reader({ ready }: { ready: boolean }) {
    const interact = useActiveLearning(ready, "reader-a");
    return (
      <Pressable onPress={interact}>
        <Text>Read</Text>
      </Pressable>
    );
  }
  const view = render(<Reader ready={false} />);
  act(() => jest.advanceTimersByTime(20_000));
  view.rerender(<Reader ready />);
  act(() => jest.advanceTimersByTime(10_000));
  fireEvent.press(view.getByText("Read"));
  expect(active).toBe(10_000);
  act(() => jest.advanceTimersByTime(5_000));
  mockFocused = false;
  view.rerender(<Reader ready />);
  expect(active).toBe(15_000);
  act(() => jest.advanceTimersByTime(20_000));
  fireEvent.press(view.getByText("Read"));
  expect(active).toBe(15_000);
});

it("does not offer from a retained but unfocused Home screen", () => {
  function Home() {
    useAnalyticsStoppingPoint(true);
    return null;
  }
  mockFocused = false;
  const view = render(<Home />);
  expect(mobileUsageActivity.stoppingPoint().naturalStop).toBe(false);
  mockFocused = true;
  view.rerender(<Home />);
  expect(mobileUsageActivity.stoppingPoint().naturalStop).toBe(true);
  mockFocused = false;
  view.rerender(<Home />);
  expect(mobileUsageActivity.stoppingPoint().naturalStop).toBe(false);
});

it("binds accepted completion to its session owner, not a replacement or unmounted screen", () => {
  const completed = [jest.fn(), jest.fn()];
  let next = 0;
  jest.spyOn(mobileUsageActivity, "beginAttempt").mockImplementation(() => ({
    ready: jest.fn(),
    complete: completed[next++],
    dispose: jest.fn(),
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

it("does not turn an old review completion into a new post-consent attempt on refocus", () => {
  const begin = jest.spyOn(mobileUsageActivity, "beginAttempt");
  const postConsentCompletion = jest.fn();
  let complete: (identity: unknown) => void = () => {};
  function Review({ identity }: { identity: string }) {
    complete = useLearningAttempt("review", identity);
    return null;
  }
  // No bound optional runtime yet: this attempt is inactive.
  const view = render(<Review identity="old-session" />);
  mockFocused = false;
  view.rerender(<Review identity="old-session" />);
  // Simulate a newly available grant while away. A fresh attempt can now collect.
  begin.mockReturnValue({
    ready: jest.fn(),
    complete: postConsentCompletion,
    dispose: jest.fn(),
  });
  mockFocused = true;
  view.rerender(<Review identity="old-session" />);
  complete("old-session");
  expect(postConsentCompletion).not.toHaveBeenCalled();
  expect(begin).toHaveBeenCalledTimes(1);
  view.rerender(<Review identity="new-session" />);
  complete("new-session");
  expect(postConsentCompletion).toHaveBeenCalledTimes(1);
});
