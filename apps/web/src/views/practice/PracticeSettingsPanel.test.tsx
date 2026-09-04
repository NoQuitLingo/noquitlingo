// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import PracticeSettingsPanel from "./PracticeSettingsPanel";

describe("PracticeSettingsPanel", () => {
  it("updates feedback language without leaving practice", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <PracticeSettingsPanel
        settings={{
          user_id: "u1",
          feedback_mode: "bilingual",
          difficulty_preference: "auto",
          reflection_prompt_enabled: true,
          skeleton_hints_enabled: true,
        }}
        onChange={onChange}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: /english immersion/i }),
    );

    expect(onChange).toHaveBeenCalledWith({ feedback_mode: "target" });
  });
});
