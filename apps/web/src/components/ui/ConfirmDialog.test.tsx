// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfirmDialog } from "./Dialog";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ConfirmDialog", () => {
  it("confirms from the app dialog without calling the native browser confirm", async () => {
    const nativeConfirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const onConfirm = vi.fn();

    render(
      <ConfirmDialog
        isOpen
        title="Delete saved account?"
        message="This removes the saved session on this device."
        confirmText="Delete"
        confirmVariant="danger"
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(nativeConfirm).not.toHaveBeenCalled();
  });
});
