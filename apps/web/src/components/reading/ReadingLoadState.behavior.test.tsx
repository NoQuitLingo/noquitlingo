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
    "offers a back action and an icon-only retry (library: %s)",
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
      expect(screen.getByText("We couldn't load this book.")).toBeVisible();
      expect(screen.queryByText("Reading")).not.toBeInTheDocument();
      expect(screen.queryByText("Learning migration")).not.toBeInTheDocument();
      expect(screen.queryByText(label)).not.toBeInTheDocument();
      const retryButton = screen.getByRole("button", {
        name: "Try loading book again",
      });
      expect(retryButton).toBeVisible();
      expect(retryButton).toHaveTextContent(/^$/);

      await user.click(backButton);
      await user.click(retryButton);

      expect(onBack).toHaveBeenCalledTimes(1);
      expect(onRetry).toHaveBeenCalledTimes(1);
    },
  );
});
