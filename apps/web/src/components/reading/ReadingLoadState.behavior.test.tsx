import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { message } from "@lumoralingo/i18n";

import { ReadingLoadState } from "./ReadingLoadState";

describe("ReadingLoadState", () => {
  it.each([
    [false, "Back"],
    [true, "Back to library"],
  ] as const)(
    "names the back destination in the status header (library: %s)",
    async (backToLibrary, label) => {
      const user = userEvent.setup();
      const onBack = vi.fn();
      const onRetry = vi.fn();

      render(
        <ReadingLoadState
          message={message("reading:errors.loadFailed")}
          onBack={onBack}
          onRetry={onRetry}
          backToLibrary={backToLibrary}
        />,
      );

      const backButton = screen.getByRole("button", {
        name: label,
      });
      const header = backButton.closest("header");

      expect(header).not.toBeNull();
      expect(
        within(header as HTMLElement).getByRole("heading", {
          name: "Book unavailable",
        }),
      ).toBeVisible();
      const errorMessage = screen.getByText(
        "We couldn't load this book. Try again.",
      );
      expect(errorMessage).toBeVisible();
      expect(errorMessage.parentElement).toBe(header);
      expect(screen.queryByText("Reading")).not.toBeInTheDocument();
      expect(screen.queryByText("Learning migration")).not.toBeInTheDocument();
      expect(screen.queryByText(label)).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();

      await user.click(backButton);
      await user.click(screen.getByRole("button", { name: "Try again" }));

      expect(onBack).toHaveBeenCalledTimes(1);
      expect(onRetry).toHaveBeenCalledTimes(1);
    },
  );
});
