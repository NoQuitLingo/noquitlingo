import React from "react";
import { Modal } from "react-native";
import {
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import {
  LastPageLight,
  LoadErrorLight,
  SaveConflictWithRowsDark,
  SavingWithRowsLight,
} from "./AudiobookTranscriptPicker.stories";
import { MobileThemeScope } from "../../theme";

jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
// Resolve the real native overlay export before the first interaction deadline.
void jest.requireActual<typeof import("react-native")>("react-native").Modal;

it("hides the real modal, replays conflict, and recovers with a local choice", () => {
  const Preview = SaveConflictWithRowsDark.render;
  const view = render(
    <MobileThemeScope theme="dark">
      <Preview />
    </MobileThemeScope>,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    /This chapter or your choice changed/,
  );
  fireEvent.press(
    screen.getByTestId("audiobook-transcript-choice-publication-recent"),
  );
  expect(
    screen.getByRole("header", { name: "Choose transcript" }),
  ).toBeVisible();

  fireEvent.press(screen.getByRole("button", { name: "Close" }));
  expect(
    screen.queryByRole("header", { name: "Choose transcript" }),
  ).toBeNull();
  fireEvent.press(screen.getByTestId("audiobook-transcript-picker-open"));
  expect(screen.getByRole("alert")).toBeVisible();
  fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    within(
      screen.getByTestId("audiobook-transcript-choice-publication-selected"),
    ).getByText("Selected"),
  ).toBeVisible();

  fireEvent.press(
    screen.getByTestId("audiobook-transcript-choice-publication-recent"),
  );
  expect(
    screen.queryByRole("header", { name: "Choose transcript" }),
  ).toBeNull();
  fireEvent.press(screen.getByTestId("audiobook-transcript-picker-open"));
  expect(
    within(
      screen.getByTestId("audiobook-transcript-choice-publication-recent"),
    ).getByText("Selected"),
  ).toBeVisible();
  expect(screen.getByRole("alert")).toBeVisible();
  view.unmount();

  render(<Preview />);
  expect(
    within(
      screen.getByTestId("audiobook-transcript-choice-publication-selected"),
    ).getByText("Selected"),
  ).toBeVisible();
});

it("retains a local choice across replay of an error with no loaded page", () => {
  const Preview = LoadErrorLight.render;
  render(<Preview />);
  expect(screen.getByRole("alert")).toBeVisible();
  expect(
    screen.queryByTestId("audiobook-transcript-choice-publication-recent"),
  ).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  fireEvent.press(
    screen.getByTestId("audiobook-transcript-choice-publication-recent"),
  );
  fireEvent.press(screen.getByTestId("audiobook-transcript-picker-open"));
  expect(screen.getByRole("alert")).toBeVisible();
  fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(
    within(
      screen.getByTestId("audiobook-transcript-choice-publication-recent"),
    ).getByText("Selected"),
  ).toBeVisible();
});

it("starts at the last boundary and traverses both local pages", () => {
  const Preview = LastPageLight.render;
  render(<Preview />);
  expect(
    screen.getByTestId("audiobook-transcript-choice-publication-earliest"),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
  fireEvent.press(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
  expect(screen.getByText("Imported default")).toBeVisible();
  expect(
    screen.queryByTestId("audiobook-transcript-choice-publication-earliest"),
  ).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Next page" }));
  expect(
    screen.getByTestId("audiobook-transcript-choice-publication-earliest"),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
});

it("keeps rows busy and lets native back hide and reopen the frozen modal", () => {
  const Preview = SavingWithRowsLight.render;
  render(<Preview />);
  expect(screen.getByText("Loading…")).toBeVisible();
  const row = screen.getByTestId(
    "audiobook-transcript-choice-publication-recent",
  );
  expect(row).toBeDisabled();
  expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
  fireEvent.press(row);
  expect(
    screen.getByRole("header", { name: "Choose transcript" }),
  ).toBeVisible();
  fireEvent(screen.UNSAFE_getByType(Modal), "requestClose");
  expect(
    screen.queryByRole("header", { name: "Choose transcript" }),
  ).toBeNull();
  fireEvent.press(screen.getByTestId("audiobook-transcript-picker-open"));
  expect(screen.getByText("Loading…")).toBeVisible();
  expect(
    screen.getByTestId("audiobook-transcript-choice-publication-recent"),
  ).toBeDisabled();
});
