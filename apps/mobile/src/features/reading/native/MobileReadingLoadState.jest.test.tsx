import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { MobileReadingLoadState } from "./MobileReadingLoadState";

describe("MobileReadingLoadState", () => {
  it("shows a terminal error with retry and back actions instead of a spinner", () => {
    const onRetry = jest.fn();
    const onBack = jest.fn();

    render(
      <MobileReadingLoadState
        error="Your saved reading and review positions are safe."
        isMigrationBlocked
        onRetry={onRetry}
        onBack={onBack}
      />,
    );

    expect(screen.getByTestId("mobile-reading-load-error")).toBeTruthy();
    expect(screen.getByText("Learning migration")).toBeTruthy();
    expect(
      screen.getByText("Your saved reading and review positions are safe."),
    ).toBeTruthy();
    expect(screen.queryByTestId("mobile-reading-loading-indicator")).toBeNull();

    fireEvent.press(screen.getByLabelText("Try loading book again"));
    fireEvent.press(screen.getByLabelText("Back to library"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("shows a labeled spinner while the book request is pending", () => {
    render(
      <MobileReadingLoadState
        error={null}
        onRetry={jest.fn()}
        onBack={jest.fn()}
      />,
    );

    expect(screen.getByLabelText("Loading book")).toBeTruthy();
    expect(screen.getByTestId("mobile-reading-loading-indicator")).toBeTruthy();
  });
});
