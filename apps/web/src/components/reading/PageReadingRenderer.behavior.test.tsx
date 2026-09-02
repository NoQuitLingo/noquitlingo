import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import PageReadingRenderer from "./PageReadingRenderer";

describe("PageReadingRenderer recovery", () => {
  it("offers a retry without exposing a failed page URL", async () => {
    const user = userEvent.setup();
    render(
      <PageReadingRenderer
        articleId="epub:book:0"
        title="Illustrated Chapter"
        blocks={[
          {
            type: "image",
            image_path: "private/page.png?token=secret",
            alt: "Page one",
          },
        ]}
        onImageClick={() => undefined}
      />,
    );

    fireEvent.error(screen.getByRole("img", { name: "Page one" }));

    expect(
      screen.getByText("This page image couldn't be loaded."),
    ).toBeVisible();
    expect(screen.queryByText(/token=secret/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try image again" }));

    expect(screen.getByRole("img", { name: "Page one" })).toBeInTheDocument();
  });
});
