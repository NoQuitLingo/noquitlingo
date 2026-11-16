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
function Toolbar() {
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
        busy={false}
        count={1}
      />
      <div data-testid="outside">outside</div>
      <output>{value.query}</output>
    </>
  );
}
describe("Review workspace controls", () => {
  it("collapses search on Escape and outside press while retaining the query", async () => {
    render(<Toolbar />);
    await userEvent.click(
      screen.getByRole("button", { name: "Search review items" }),
    );
    await userEvent.type(screen.getByRole("textbox"), "curious{Escape}");
    expect(screen.queryByRole("textbox")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Search review items" }),
    );
    expect(screen.getByRole("textbox")).toHaveValue("curious");
    await userEvent.click(screen.getByTestId("outside"));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("curious")).toBeVisible();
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
