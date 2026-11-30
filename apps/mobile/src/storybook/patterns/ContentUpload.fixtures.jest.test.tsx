import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native";

import {
  AudiobookUploading,
  PartialSuccess,
  UnsupportedFileSelection,
} from "./ContentUpload.stories";

jest.mock("react-native-svg", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  return {
    __esModule: true,
    default: (props: Record<string, unknown>) =>
      ReactRuntime.createElement("Svg", props),
    Circle: (props: Record<string, unknown>) =>
      ReactRuntime.createElement("Circle", props),
  };
});

jest.mock("lucide-react-native", () =>
  Object.fromEntries(
    [
      "AlertTriangle",
      "CheckCircle2",
      "FileUp",
      "Pause",
      "Play",
      "Plus",
      "RefreshCw",
      "RotateCcw",
      "X",
    ].map((name) => [name, () => null]),
  ),
);

// This suite exercises card fixtures; destination sheets have their own coverage.
jest.mock("../../components/ui/NativeBottomSheet", () => ({
  NativeBottomSheet: () => null,
}));

describe("Mobile upload story lifecycle", () => {
  afterEach(() => {
    cleanup();
    jest.useRealTimers();
  });

  it("pauses, resumes, cancels and dismisses locally, then restores the starting snapshot", () => {
    render(<AudiobookUploading.render />);
    fireEvent.press(screen.getByRole("button", { name: "Pause" }));
    expect(
      screen.getByLabelText("Listening Practice.m4b"),
    ).toHaveAccessibilityValue({
      text: "Paused · 38%",
    });
    fireEvent.press(screen.getByRole("button", { name: "Resume" }));
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Canceled")).toBeTruthy();
    fireEvent.press(
      screen.getByRole("button", { name: "Dismiss upload status" }),
    );
    expect(screen.queryByTestId("mobile-content-upload-progress")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Reset example" }));
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("recovers a failed item without changing the initial partial-success snapshot", () => {
    render(<PartialSuccess.render />);
    const retryName = "Retry uploading Damaged Reference.pdf";
    fireEvent.press(screen.getByRole("button", { name: retryName }));
    expect(screen.getByText(/^Files added/)).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Reset example" }));
    expect(screen.getByText("Damaged Reference.pdf")).toBeTruthy();
    expect(screen.getByRole("button", { name: retryName })).toBeTruthy();
  });

  it("keeps the unsupported notice visible until dismissal and allows replay", () => {
    jest.useFakeTimers();
    render(<UnsupportedFileSelection.render />);
    act(() => jest.advanceTimersByTime(120_000));
    expect(screen.getByTestId("native-notice")).toBeTruthy();
    fireEvent.press(screen.getByTestId("native-notice"));
    expect(screen.queryByTestId("native-notice")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Replay notice" }));
    expect(screen.getByTestId("native-notice")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Add files" }));
    expect(screen.queryByTestId("native-notice")).toBeNull();
  });
});
