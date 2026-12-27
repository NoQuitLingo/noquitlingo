// @vitest-environment jsdom

import { useState, type FormEvent } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfirmDialog, Dialog, DialogButton } from "./Dialog";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function DialogHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open help
      </button>
      <Dialog
        isOpen={open}
        onClose={() => setOpen(false)}
        title="Keyboard help"
        footer={
          <DialogButton onClick={() => setOpen(false)}>Done</DialogButton>
        }
      >
        Available keyboard shortcuts.
      </Dialog>
    </>
  );
}

function NestedDialogHarness() {
  const [helpOpen, setHelpOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setHelpOpen(true)}>
        Open help
      </button>
      <Dialog
        isOpen={helpOpen}
        onClose={() => setHelpOpen(false)}
        title="Keyboard help"
      >
        <DialogButton onClick={() => setDetailsOpen(true)}>
          Open details
        </DialogButton>
      </Dialog>
      <Dialog
        isOpen={detailsOpen}
        onClose={() => setDetailsOpen(false)}
        title="Shortcut details"
      >
        Detailed shortcut help.
      </Dialog>
    </>
  );
}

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

    const dialog = screen.getByRole("dialog", {
      name: "Delete saved account?",
      description: "This removes the saved session on this device.",
    });
    expect(dialog.getAttribute("data-dialog-presentation")).toBe("compact");
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const remove = screen.getByRole("button", { name: "Delete" });
    expect(cancel.classList.contains("bg-action-secondary-bg")).toBe(true);
    expect(remove.classList.contains("text-action-destructive-fg")).toBe(true);
    await userEvent.click(remove);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(nativeConfirm).not.toHaveBeenCalled();
  });

  it("traps focus, closes with Escape, and restores the trigger", async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);

    const trigger = screen.getByRole("button", { name: "Open help" });
    await user.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Keyboard help" });
    const close = screen.getByRole("button", { name: "Close dialog" });
    await waitFor(() => expect(document.activeElement).toBe(close));
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-labelledby")).not.toBe("dialog-title");
    expect(document.body.style.overflow).toBe("hidden");

    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Done" }),
    );
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(document.body.style.overflow).toBe("");
  });

  it("supports the project responsive-sheet presentation and header description", () => {
    render(
      <Dialog
        isOpen
        onClose={vi.fn()}
        title="Add audiobook"
        description="Choose how to add it."
        presentation="responsive-sheet"
      >
        Add methods
      </Dialog>,
    );

    const dialog = screen.getByRole("dialog", { name: "Add audiobook" });
    const descriptionId = dialog.getAttribute("aria-describedby");
    expect(dialog.getAttribute("data-dialog-presentation")).toBe(
      "responsive-sheet",
    );
    expect(descriptionId).toBeTruthy();
    expect(document.getElementById(descriptionId!)?.textContent).toBe(
      "Choose how to add it.",
    );
  });

  it("keeps the underlying dialog open when a nested dialog closes", async () => {
    const user = userEvent.setup();
    render(<NestedDialogHarness />);

    const outerTrigger = screen.getByRole("button", { name: "Open help" });
    await user.click(outerTrigger);
    const nestedTrigger = screen.getByRole("button", { name: "Open details" });
    await user.click(nestedTrigger);

    expect(screen.getAllByRole("dialog")).toHaveLength(2);
    await user.keyboard("{Escape}");

    expect(
      screen.queryByRole("dialog", { name: "Shortcut details" }),
    ).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Keyboard help" }),
    ).not.toBeNull();
    expect(document.activeElement).toBe(nestedTrigger);
    expect(document.body.style.overflow).toBe("hidden");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(outerTrigger);
    expect(document.body.style.overflow).toBe("");
  });

  it("keeps every close action disabled while confirmation is busy", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <ConfirmDialog
        isOpen
        title="Delete wordbook?"
        message="This cannot be undone."
        confirmText="Deleting…"
        confirmVariant="danger"
        confirmDisabled
        onClose={onClose}
        onConfirm={vi.fn()}
      />,
    );

    expect(
      (
        screen.getByRole("button", {
          name: "Close dialog",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Deleting…" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("uses non-submitting buttons by default", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <DialogButton>Cancel</DialogButton>
      </form>,
    );

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
