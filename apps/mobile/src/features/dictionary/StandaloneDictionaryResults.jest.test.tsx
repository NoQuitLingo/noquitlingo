import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import type { StandaloneLookupState } from "@lumoralingo/shared";
import { getActiveNativeNotice } from "../../components/ui/nativeNotice";
import { StandaloneDictionaryResults } from "./StandaloneDictionaryResults";

jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);
jest.mock("../../components/DeviceDictionaryBody", () => ({
  DeviceDictionaryBody: () => null,
}));

it("puts the failed lookup retry in one iconless notice instead of the results body", () => {
  const state: StandaloneLookupState = {
    epoch: 1,
    text: "ephemeral",
    mode: "dictionary",
    requestedMode: "dictionary",
    access: "online",
    validation: null,
    dictionary: {
      data: {
        word: "ephemeral",
        found: false,
        sources: [],
        dictionaryState: "unavailable",
      },
      pending: false,
    },
    brief: null,
    detail: null,
    briefComplete: false,
    detailComplete: false,
    pendingStage: null,
    explanationError: null,
    explanationErrorStage: null,
  };
  const retry = jest.fn();
  const results = (pending: boolean) => (
    <StandaloneDictionaryResults
      state={{ ...state, dictionary: { ...state.dictionary, pending } }}
      onLookup={jest.fn()}
      onRetire={jest.fn()}
      onRetry={retry}
    />
  );
  const { rerender, unmount } = render(results(false));

  const notice = getActiveNativeNotice();
  expect(notice).toMatchObject({
    message: "Couldn't load definitions. Try again",
    showIcon: false,
  });
  expect(screen.queryByText("Try again")).toBeNull();
  act(() => notice?.action?.onPress());
  expect(retry).toHaveBeenCalledTimes(1);

  rerender(results(true));
  expect(getActiveNativeNotice()).toBeNull();
  rerender(results(false));
  expect(getActiveNativeNotice()?.id).not.toBe(notice?.id);
  unmount();
  expect(getActiveNativeNotice()).toBeNull();
});
