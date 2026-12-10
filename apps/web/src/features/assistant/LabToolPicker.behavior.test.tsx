import { useState } from "react";
import type { Name } from "@lumoralingo/shared/assistant";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { LabToolPicker } from "./LabToolPicker";

it("keeps hidden selections when toggling a search result, but clears them with the global action", async () => {
  const user = userEvent.setup();
  function IdlePicker() {
    const [selected, setSelected] = useState<readonly Name[]>([
      "play",
      "find_highlight",
    ]);
    return (
      <LabToolPicker
        state="idle"
        actions={["find_highlight"]}
        selected={[...selected]}
        controller={{ setSelection: setSelected }}
      />
    );
  }
  render(<IdlePicker />);
  await user.click(screen.getByRole("button", { name: "2 tools selected" }));
  await user.type(screen.getByRole("searchbox"), "find_highlight");
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  expect(
    screen.getByRole("button", { name: "2 tools selected" }),
  ).toBeInTheDocument();

  // The identifier is part of the clickable label, not a separate control.
  await user.click(screen.getByText("find_highlight"));
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  expect(
    screen.getByRole("button", { name: "1 tool selected" }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /^Deselect all \d+$/ }));
  await user.click(screen.getByRole("button", { name: "Clear search" }));
  expect(
    screen.getByRole("checkbox", { name: "Play lesson audio" }),
  ).not.toBeChecked();
  expect(
    screen.getByRole("button", { name: "0 tools selected" }),
  ).toBeInTheDocument();
});

it("exposes only selected tools available in the connected scene, as read-only checkboxes", async () => {
  const user = userEvent.setup();
  render(
    <LabToolPicker
      state="ready"
      actions={["play", "recorded_study_time"]}
      selected={["next_sentence", "recorded_study_time"]}
      controller={{ setSelection: vi.fn() }}
    />,
  );
  await user.click(screen.getByRole("button", { name: "1 tool selected" }));
  const checkbox = screen.getByRole("checkbox");
  expect(checkbox).toHaveAccessibleName("Recorded study time");
  expect(checkbox).toBeChecked();
  expect(checkbox).toBeDisabled();
  expect(screen.queryByRole("group", { name: /Front-end tools/ })).toBeNull();
});
