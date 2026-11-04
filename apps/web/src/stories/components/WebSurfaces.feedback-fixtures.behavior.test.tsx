import { StrictMode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebThemeScope } from "../../theme";

import {
  ActionableErrorToast,
  BusyDestructiveConfirmation,
  DestructiveConfirmation,
  SuccessToast,
} from "./WebSurfaces.stories";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Web feedback review fixtures", () => {
  it("keeps an error and its local recovery visible until dismissal, with repeatable replay", () => {
    vi.useFakeTimers();
    render(<StrictMode>{ActionableErrorToast.render()}</StrictMode>);

    act(() => vi.advanceTimersByTime(120_000));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveClass("opacity-100");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We couldn't load your podcast subscriptions.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    act(() => vi.advanceTimersByTime(120_000));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Your podcast subscriptions are up to date.",
    );
    expect(screen.getByRole("status")).toHaveClass("opacity-100");

    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss notification" }),
    );
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Replay notification" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Replay notification" }),
    );
    act(() => vi.advanceTimersByTime(120_000));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveClass("opacity-100");
  });

  it("replays the directly selected success without leaving duplicates", () => {
    vi.useFakeTimers();
    render(SuccessToast.render());

    act(() => vi.advanceTimersByTime(120_000));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Saved learning preference",
    );
    fireEvent.click(screen.getByRole("button", { name: "Replay" }));
    act(() => vi.advanceTimersByTime(120_000));
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveClass("opacity-100");

    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss notification" }),
    );
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("closes and reopens the actual confirmation, then recovers a failed local removal", async () => {
    const user = userEvent.setup();
    render(
      <WebThemeScope theme="dark">
        {DestructiveConfirmation.render()}
      </WebThemeScope>,
    );

    expect(document.body).toHaveAttribute("data-theme", "dark");
    expect(screen.getByRole("dialog")).toHaveAccessibleName(
      "Remove account from this device?",
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show confirmation" }));
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByRole("button", { name: "Removing…" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Simulate failure" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Nothing was removed.",
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "The saved session was removed from this device.",
    );

    await user.click(screen.getByRole("button", { name: "Show confirmation" }));
    expect(screen.getByRole("button", { name: "Remove" })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "maya@example.com is saved on this device.",
    );
  });

  it("holds the selected busy state with production actions disabled until a fixture result", () => {
    vi.useFakeTimers();
    render(BusyDestructiveConfirmation.render());

    act(() => vi.advanceTimersByTime(120_000));
    expect(screen.getByRole("button", { name: "Removing…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close dialog" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Simulate success" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show confirmation" }));
    expect(screen.getByRole("button", { name: "Removing…" })).toBeDisabled();
  });
});
