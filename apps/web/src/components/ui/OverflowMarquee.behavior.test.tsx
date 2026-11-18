import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OverflowMarquee } from "./OverflowMarquee";

afterEach(() => vi.restoreAllMocks());

it("scrolls overflowing titles and stops when resized to fit", () => {
  let width = 100;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => width,
  );
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(300);
  render(<OverflowMarquee text="The complete long PDF title" testId="title" />);
  const track = screen.getByTestId("title-track");
  expect(track).toHaveClass("podcast-title-marquee");
  expect(track.style.getPropertyValue("--podcast-title-scroll-distance")).toBe(
    "-200px",
  );
  expect(screen.getByTestId("title")).toHaveAttribute(
    "title",
    "The complete long PDF title",
  );
  width = 400;
  fireEvent(window, new Event("resize"));
  expect(track).not.toHaveClass("podcast-title-marquee");
});
