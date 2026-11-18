import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { WebThemeScope } from "../../theme";
import {
  LastPageLight,
  LoadErrorLight,
  SaveConflictWithRowsDark,
  SavingWithRowsLight,
} from "./AudiobookTranscriptPicker.stories";

it("closes the real dialog, replays conflict, and recovers with a local choice", () => {
  const Preview = SaveConflictWithRowsDark.render;
  const originalTheme = document.body.getAttribute("data-theme");
  const originalScheme = document.body.style.colorScheme;
  const view = render(
    <WebThemeScope theme="dark">
      <Preview />
    </WebThemeScope>,
  );
  expect(document.body).toHaveAttribute("data-theme", "dark");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "This chapter or your choice changed",
  );
  fireEvent.click(
    screen.getByTestId("audiobook-transcript-choice-publication-recent"),
  );
  expect(screen.getByRole("dialog")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByTestId("audiobook-transcript-picker-open"));
  expect(screen.getByRole("alert")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(
    within(
      screen.getByTestId("audiobook-transcript-choice-publication-selected"),
    ).getByText("Selected"),
  ).toBeInTheDocument();

  fireEvent.click(
    screen.getByTestId("audiobook-transcript-choice-publication-recent"),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByTestId("audiobook-transcript-picker-open"));
  expect(
    within(
      screen.getByTestId("audiobook-transcript-choice-publication-recent"),
    ).getByText("Selected"),
  ).toBeInTheDocument();
  expect(screen.getByRole("alert")).toBeInTheDocument();
  view.unmount();
  expect(document.body.getAttribute("data-theme")).toBe(originalTheme);
  expect(document.body.style.colorScheme).toBe(originalScheme);

  render(<Preview />);
  expect(
    within(
      screen.getByTestId("audiobook-transcript-choice-publication-selected"),
    ).getByText("Selected"),
  ).toBeInTheDocument();
});

it("retains a local choice across replay of an error with no loaded page", () => {
  const Preview = LoadErrorLight.render;
  render(<Preview />);
  expect(screen.getByRole("alert")).toBeInTheDocument();
  expect(
    screen.queryByTestId("audiobook-transcript-choice-publication-recent"),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  fireEvent.click(
    screen.getByTestId("audiobook-transcript-choice-publication-recent"),
  );
  fireEvent.click(screen.getByTestId("audiobook-transcript-picker-open"));
  expect(screen.getByRole("alert")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    within(
      screen.getByTestId("audiobook-transcript-choice-publication-recent"),
    ).getByText("Selected"),
  ).toBeInTheDocument();
});

it("starts at the last boundary and traverses both local pages", () => {
  const Preview = LastPageLight.render;
  render(<Preview />);
  expect(
    screen.getByTestId("audiobook-transcript-choice-publication-earliest"),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
  expect(screen.getByText("Imported default")).toBeInTheDocument();
  expect(
    screen.queryByTestId("audiobook-transcript-choice-publication-earliest"),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(
    screen.getByTestId("audiobook-transcript-choice-publication-earliest"),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
});

it("keeps retained rows busy and lets Escape close and reopen the frozen state", () => {
  const Preview = SavingWithRowsLight.render;
  render(<Preview />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading");
  const row = screen.getByTestId(
    "audiobook-transcript-choice-publication-recent",
  );
  expect(row).toBeDisabled();
  expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
  fireEvent.click(row);
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByTestId("audiobook-transcript-picker-open"));
  expect(screen.getByRole("status")).toHaveTextContent("Loading");
  expect(
    screen.getByTestId("audiobook-transcript-choice-publication-recent"),
  ).toBeDisabled();
});
