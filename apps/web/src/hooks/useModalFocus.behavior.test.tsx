import { startTransition, Suspense } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useModalFocus } from "./useModalFocus";

const pending = new Promise<never>(() => {});

function Modal({
  onClose,
  closeDisabled = false,
  focusContainerOnOpen = false,
  suspend = false,
}: {
  onClose: () => void;
  closeDisabled?: boolean;
  focusContainerOnOpen?: boolean;
  suspend?: boolean;
}) {
  const ref = useModalFocus<HTMLDivElement>({
    open: true,
    onClose,
    closeDisabled,
    focusContainerOnOpen,
  });
  if (suspend) throw pending;
  return (
    <div ref={ref} role="dialog" aria-label="Test dialog" tabIndex={-1}>
      <button>First action</button>
      <button>Second action</button>
    </div>
  );
}

describe("modal focus", () => {
  it("can focus the dialog shell initially without weakening the focus trap", () => {
    render(<Modal onClose={vi.fn()} focusContainerOnOpen />);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveFocus();

    fireEvent.keyDown(document, { key: "Tab" });
    expect(screen.getByRole("button", { name: "First action" })).toHaveFocus();

    dialog.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "Second action" })).toHaveFocus();
  });
});

describe("modal committed callbacks", () => {
  it("does not expose props from a suspended transition to the open dialog", () => {
    const committedClose = vi.fn();
    const suspendedClose = vi.fn();
    const { rerender } = render(
      <Suspense fallback={<p>Loading</p>}>
        <Modal onClose={committedClose} />
      </Suspense>,
    );
    startTransition(() => {
      rerender(
        <Suspense fallback={<p>Loading</p>}>
          <Modal onClose={suspendedClose} closeDisabled suspend />
        </Suspense>,
      );
    });

    expect(screen.getByRole("dialog")).toBeVisible();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(committedClose).toHaveBeenCalledTimes(1);
    expect(suspendedClose).not.toHaveBeenCalled();
  });

  it("uses newly committed callbacks and disabled state without resetting focus", () => {
    const firstClose = vi.fn();
    const nextClose = vi.fn();
    const { rerender } = render(<Modal onClose={firstClose} />);
    const second = screen.getByRole("button", { name: "Second action" });
    second.focus();
    rerender(<Modal onClose={nextClose} closeDisabled />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(firstClose).not.toHaveBeenCalled();
    expect(nextClose).not.toHaveBeenCalled();
    expect(second).toHaveFocus();

    rerender(<Modal onClose={nextClose} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(nextClose).toHaveBeenCalledTimes(1);
    expect(second).toHaveFocus();
  });
});
