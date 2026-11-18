import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it, expect } from "vitest";
import { NanoPreparationController } from "@lumoralingo/shared/speech/nano/preparation";
import { NanoPreparationRow } from "./NanoPreparationRow";

it.each([
  { persistent: true, status: "Ready offline" },
  { persistent: false, status: "Ready for this session" },
])(
  "reports $status after the pronunciation download",
  async ({ persistent, status }) => {
    const controller = new NanoPreparationController(1536, async () => ({
      persistent,
    }));
    const user = userEvent.setup();
    render(<NanoPreparationRow controller={controller} />);

    expect(screen.getByText("1.5 KB download")).toBeVisible();
    await user.click(
      screen.getByRole("button", {
        name: "Download offline pronunciation engine",
      }),
    );
    expect(screen.getByRole("status")).toHaveTextContent(status);
  },
);
