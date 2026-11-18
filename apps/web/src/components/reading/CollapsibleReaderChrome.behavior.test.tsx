import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { useScrollReaderChrome } from "../../hooks/useScrollReaderChrome";
import { CollapsibleReaderChrome } from "./CollapsibleReaderChrome";

function Reader({ identity = "book", locked = false }) {
  const chrome = useScrollReaderChrome(identity, locked);
  return (
    <>
      <CollapsibleReaderChrome hidden={chrome.hidden}>
        <button>Reader tools</button>
      </CollapsibleReaderChrome>
      <main data-testid="pages" {...chrome.scrollBindings}>
        <div data-testid="nested-scroll" />
      </main>
    </>
  );
}

it("hides controls while reading down and restores them on reverse scroll and keyboard focus", () => {
  render(<Reader />);
  const pages = screen.getByTestId("pages");
  fireEvent.wheel(pages, { deltaY: 80 });
  expect(screen.queryByRole("button", { name: "Reader tools" })).toBeNull();
  expect(document.querySelector("[data-reader-chrome]")).toHaveAttribute(
    "inert",
  );
  fireEvent.wheel(pages, { deltaY: -30 });
  expect(screen.getByRole("button", { name: "Reader tools" })).toBeVisible();
  fireEvent.wheel(pages, { deltaY: 80 });
  fireEvent.keyDown(window, { key: "Tab" });
  expect(screen.getByRole("button", { name: "Reader tools" })).toBeVisible();
});

it("ignores programmatic nested scrolling, handles touch input, and resets for another book", () => {
  const { rerender } = render(<Reader />);
  const nested = screen.getByTestId("nested-scroll");
  fireEvent.scroll(nested, { target: { scrollTop: 100 } });
  fireEvent.scroll(nested, { target: { scrollTop: 140 } });
  expect(screen.getByRole("button")).toBeVisible();
  fireEvent.touchStart(nested, { touches: [{ clientX: 40, clientY: 180 }] });
  fireEvent.touchMove(nested, { touches: [{ clientX: 40, clientY: 140 }] });
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<Reader identity="next-book" />);
  expect(screen.getByRole("button")).toBeVisible();
});

it("does not double-count wheel input and its resulting scroll events", () => {
  render(<Reader />);
  const pages = screen.getByTestId("pages");
  fireEvent.scroll(pages, { target: { scrollTop: 100 } });
  fireEvent.wheel(pages, { deltaY: 12 });
  fireEvent.scroll(pages, { target: { scrollTop: 112 } });
  expect(screen.getByRole("button")).toBeVisible();
  fireEvent.wheel(pages, { deltaY: 12 });
  expect(screen.queryByRole("button")).toBeNull();
});

it("keeps open tools visible and does not treat pinch zoom as reading", () => {
  const { rerender } = render(<Reader locked />);
  fireEvent.wheel(screen.getByTestId("pages"), { deltaY: 100 });
  expect(screen.getByRole("button")).toBeVisible();
  rerender(<Reader />);
  fireEvent.wheel(screen.getByTestId("pages"), { deltaY: 100, ctrlKey: true });
  expect(screen.getByRole("button")).toBeVisible();
});
