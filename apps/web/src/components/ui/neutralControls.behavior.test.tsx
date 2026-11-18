import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Button, Input, Select } from "./index";

describe("neutral controls", () => {
  it("keeps primary and secondary actions operable with paired foreground roles", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>Save</Button>);
    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toHaveClass(
      "bg-action-primary-bg",
      "text-action-primary-fg",
    );
    await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <Button variant="secondary" onClick={onClick}>
        Save
      </Button>,
    );
    expect(button).toHaveClass(
      "bg-action-secondary-bg",
      "text-action-secondary-fg",
    );
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(2);

    rerender(
      <Button variant="secondary" isLoading onClick={onClick}>
        Save
      </Button>,
    );
    expect(button).toBeDisabled();
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("retains input and select error semantics without a competing neutral border", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Input aria-label="Goal" error="Enter a goal" />
        <Select
          label="Mode"
          error="Choose a mode"
          options={[
            { value: "", label: "Select mode" },
            { value: "reading", label: "Reading" },
          ]}
        />
      </>,
    );
    const input = screen.getByRole("textbox", { name: "Goal" });
    await user.type(input, "Daily reading");
    expect(input).toHaveValue("Daily reading");
    expect(input).toHaveAccessibleDescription("Enter a goal");
    const select = screen.getByRole("combobox", { name: "Mode" });
    await user.selectOptions(select, "reading");
    expect(select).toHaveValue("reading");
    expect(select).toHaveAccessibleDescription("Choose a mode");
    for (const control of [input, select]) {
      expect(control).toHaveAttribute("aria-invalid", "true");
      expect(control).toHaveClass("border-status-error-fg/50");
      expect(control).not.toHaveClass(
        "border-border-input",
        "focus:ring-focus-ring/50",
      );
    }
  });
});
