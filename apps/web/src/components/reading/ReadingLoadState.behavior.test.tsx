import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ReadingLoadState } from "./ReadingLoadState";

describe("ReadingLoadState", () => {
  it("keeps back navigation in the status header and retry as the only text action", async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    const onRetry = vi.fn();

    render(
      <ReadingLoadState
        message="This book needs to be imported again."
        onBack={onBack}
        onRetry={onRetry}
      />,
    );

    const backButton = screen.getByRole("button", {
      name: "Back to library",
    });
    const header = backButton.closest("header");

    expect(header).not.toBeNull();
    expect(
      within(header as HTMLElement).getByRole("heading", {
        name: "Book unavailable",
      }),
    ).toBeVisible();
    const message = screen.getByText("This book needs to be imported again.");
    expect(message).toBeVisible();
    expect(message.parentElement).toBe(header);
    expect(screen.queryByText("Reading")).not.toBeInTheDocument();
    expect(screen.queryByText("Learning migration")).not.toBeInTheDocument();
    expect(screen.queryByText("Back to library")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();

    await user.click(backButton);
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
