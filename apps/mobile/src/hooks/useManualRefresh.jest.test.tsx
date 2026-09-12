import React from "react";
import { Pressable, Text } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { authService } from "@lumoralingo/api";
import type { ReadRefreshOutcome } from "@lumoralingo/shared";
import { useManualRefresh } from "./useManualRefresh";

function Harness({
  action,
  onFailure,
  scope = "account-a",
}: {
  action: () => Promise<ReadRefreshOutcome>;
  onFailure: (error: unknown) => void;
  scope?: string;
}) {
  const { refresh, refreshing } = useManualRefresh(action, scope, onFailure);
  return (
    <Pressable accessibilityRole="button" onPress={() => void refresh()}>
      <Text>{refreshing ? "Refreshing" : "Refresh"}</Text>
    </Pressable>
  );
}

afterEach(() => jest.restoreAllMocks());

it("coalesces a gesture and reports one resolved retained-cache failure", async () => {
  let finish!: (outcome: ReadRefreshOutcome) => void;
  const action = jest.fn(
    () =>
      new Promise<ReadRefreshOutcome>((resolve) => {
        finish = resolve;
      }),
  );
  const onFailure = jest.fn();
  render(<Harness action={action} onFailure={onFailure} />);
  fireEvent.press(screen.getByRole("button"));
  fireEvent.press(screen.getByRole("button"));
  expect(action).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Refreshing")).toBeTruthy();
  await act(async () =>
    finish([
      { data: { result: { refreshFailed: true } } },
      { error: new Error("second lane") },
    ]),
  );
  expect(onFailure).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Refresh")).toBeTruthy();
});

it("does not replay a late failure after account A to B to A", async () => {
  let epoch = 0;
  jest.spyOn(authService, "captureRuntimeGuard").mockImplementation(() => {
    const started = epoch;
    return () => epoch === started;
  });
  let fail!: (error: Error) => void;
  const action = () =>
    new Promise<ReadRefreshOutcome>((_resolve, reject) => {
      fail = reject;
    });
  const onFailure = jest.fn();
  render(<Harness action={action} onFailure={onFailure} />);
  fireEvent.press(screen.getByRole("button"));
  epoch += 2;
  await act(async () => fail(new Error("retired request")));
  expect(onFailure).not.toHaveBeenCalled();
  expect(screen.getByText("Refresh")).toBeTruthy();
});

it("does not show feedback after leaving the screen and can retry after a failure", async () => {
  const onFailure = jest.fn();
  const action = jest
    .fn<Promise<ReadRefreshOutcome>, []>()
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce({ error: null });
  const view = render(<Harness action={action} onFailure={onFailure} />);
  fireEvent.press(screen.getByRole("button"));
  await waitFor(() => expect(onFailure).toHaveBeenCalledTimes(1));
  fireEvent.press(screen.getByRole("button"));
  await waitFor(() => expect(screen.getByText("Refresh")).toBeTruthy());
  expect(onFailure).toHaveBeenCalledTimes(1);
  let fail!: (error: Error) => void;
  action.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
  );
  fireEvent.press(screen.getByRole("button"));
  view.unmount();
  await act(async () => fail(new Error("late failure")));
  expect(onFailure).toHaveBeenCalledTimes(1);
});
