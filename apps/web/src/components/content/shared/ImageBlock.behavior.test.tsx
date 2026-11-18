import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ImageBlock } from "./ImageBlock";

describe("ImageBlock recovery", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "IntersectionObserver",
      vi.fn(function () {
        return {
          observe: vi.fn(),
          disconnect: vi.fn(),
          unobserve: vi.fn(),
        };
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps a failed image visible as a calm retryable state", async () => {
    const user = userEvent.setup();
    render(
      <ImageBlock
        src="https://private.example/image?token=secret"
        alt="Chapter illustration"
      />,
    );

    fireEvent.error(screen.getByRole("img", { name: "Chapter illustration" }));

    expect(screen.getByText("This image couldn't be loaded.")).toBeVisible();
    expect(screen.queryByText(/private\.example|token=secret/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try image again" }));

    expect(
      screen.getByRole("img", { name: "Chapter illustration" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Loading image" })).toBeVisible();
  });
});
