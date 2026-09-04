import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { BackIconButton } from "./BackIconButton";

describe("BackIconButton", () => {
  it("exposes an icon-only native back action", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();

    render(<BackIconButton label="Back to Sources" onClick={onClick} />);

    const button = screen.getByRole("button", { name: "Back to Sources" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveClass("h-10", "w-10", "shrink-0");
    expect(screen.queryByText("Back to Sources")).not.toBeInTheDocument();
    expect(button.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(button.querySelector("svg")).toHaveClass("rtl:-scale-x-100");

    await user.click(button);

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("forwards the disabled state", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();

    render(
      <BackIconButton label="Back to Library" disabled onClick={onClick} />,
    );

    const button = screen.getByRole("button", { name: "Back to Library" });
    expect(button).toBeDisabled();

    await user.click(button);

    expect(onClick).not.toHaveBeenCalled();
  });
});
