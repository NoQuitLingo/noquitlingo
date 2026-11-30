import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ToastProvider, useToast } from "./Toast";

function ToastHarness({ onRetry }: { onRetry: () => void }) {
  const { addToast } = useToast();

  return (
    <>
      <button
        type="button"
        onClick={() =>
          addToast("Your changes could not be saved.", "error", undefined, {
            label: "Try again",
            onClick: onRetry,
          })
        }
      >
        Show error
      </button>
      <button type="button" onClick={() => addToast("Saved.", "success")}>
        Show success
      </button>
    </>
  );
}

describe("ToastProvider", () => {
  it("offers a recovery action and removes the notification after use", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();

    render(
      <ToastProvider>
        <ToastHarness onRetry={onRetry} />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Show error" }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your changes could not be saved.",
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(onRetry).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
  });

  it("shows text-only status feedback that the user can dismiss", async () => {
    const user = userEvent.setup();

    render(
      <ToastProvider>
        <ToastHarness onRetry={() => undefined} />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Show success" }));
    const toast = screen.getByRole("status");
    expect(toast).toHaveTextContent("Saved.");
    expect(toast.querySelector("svg")).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Dismiss notification" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("status")).not.toBeInTheDocument(),
    );
  });
});
