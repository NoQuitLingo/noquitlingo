import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ReviewBrowseToolbar,
  ReviewSourceCard,
} from "./reviewWorkspace/ReviewBrowseParts";
import type { ReviewBrowseLocation } from "@lumoralingo/shared";
vi.mock(
  "../components/CachedImage",
  () => import("../test/uncachedImageViewMock"),
);
afterEach(cleanup);
function Toolbar({
  pending = false,
  launching = false,
}: {
  pending?: boolean;
  launching?: boolean;
}) {
  const [value, setValue] = useState<ReviewBrowseLocation>({
    category: "reading",
    query: "",
    density: "context",
    view: "chapters",
  });
  return (
    <>
      <ReviewBrowseToolbar
        value={value}
        onChange={setValue}
        onReview={() => {}}
        launching={launching}
        eligibilityPending={pending}
        count={pending ? undefined : 1}
      />
      <div data-testid="outside">outside</div>
      <output>{value.query}</output>
    </>
  );
}
describe("Review workspace controls", () => {
  it("keeps a query visible on Escape and outside press until explicitly cleared", async () => {
    render(<Toolbar />);
    const searchButton = screen.getByRole("button", {
      name: "Search review items",
    });
    await userEvent.click(searchButton);
    const input = screen.getByRole("textbox", { name: "Search review items" });
    await userEvent.type(input, "curious{Escape}");
    expect(input).toBeVisible();
    expect(searchButton).toHaveFocus();
    await userEvent.click(screen.getByTestId("outside"));
    expect(input).toHaveValue("curious");
    expect(input).not.toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(
      screen.queryByRole("textbox", { name: "Search review items" }),
    ).toBeNull();
    expect(screen.queryByText("curious")).toBeNull();
    expect(searchButton).toHaveFocus();
  });
  it("blocks Review while eligibility is pending without claiming to launch", () => {
    const { rerender } = render(<Toolbar />);
    const button = screen.getByRole("button", {
      name: "Review this selection",
    });
    expect(button).toBeEnabled();

    rerender(<Toolbar pending />);
    expect(button).toBeDisabled();
    expect(button).not.toHaveAttribute("aria-busy");
    expect(screen.getByText("Review")).toBeVisible();

    rerender(<Toolbar launching />);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Review")).toBeInTheDocument();
  });
  it("offers two direct density controls", async () => {
    render(<Toolbar />);
    expect(screen.getByRole("button", { name: "Context" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.click(screen.getByRole("button", { name: "Compact" }));
    expect(screen.getByRole("button", { name: "Compact" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
  it("shows a source title outside the cover on focus and dismisses it with Escape", async () => {
    render(
      <ReviewSourceCard
        category="reading"
        selected={false}
        onSelect={() => {}}
        source={{
          id: "book:1",
          title: "A long source title",
          material_status: "canonical",
          cover_url: null,
          index_initial: "A",
          sort_key: "a",
          unit_count: 1,
          entry_count: 2,
          eligible_task_count: 1,
        }}
      />,
    );
    await userEvent.tab();
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip).toHaveTextContent("A long source title");
    expect(screen.getByRole("button").contains(tooltip)).toBe(false);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
