import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { RegistrationClosedPanel } from "./RegistrationClosedPanel";

describe("RegistrationClosedPanel", () => {
  it("keeps the icon-only login action in the closed-state header", async () => {
    const user = userEvent.setup();
    const onBackToLogin = vi.fn();

    render(<RegistrationClosedPanel onBackToLogin={onBackToLogin} />);

    const backButton = screen.getByRole("button", {
      name: "Back to sign in",
    });
    const header = backButton.closest("header");

    expect(header).not.toBeNull();
    expect(
      within(header as HTMLElement).getByRole("heading", {
        name: "Registration closed",
      }),
    ).toBeVisible();
    const description = screen.getByText(
      "Public registration is currently disabled. Please contact the administrator if you need an account.",
    );
    expect(description).toBeVisible();
    expect(description.parentElement).toBe(header);
    expect(screen.queryByText("Back to sign in")).not.toBeInTheDocument();

    await user.click(backButton);

    expect(onBackToLogin).toHaveBeenCalledTimes(1);
  });
});
