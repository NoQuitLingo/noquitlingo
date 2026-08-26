import { render, screen } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import MemoizedImage from "./MemoizedImage";

class IntersectionObserverMock implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "0px";
  readonly thresholds = [0];
  disconnect = vi.fn();
  observe = vi.fn();
  takeRecords = vi.fn(() => []);
  unobserve = vi.fn();
}

beforeAll(() => {
  vi.stubGlobal("IntersectionObserver", IntersectionObserverMock);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("MemoizedImage", () => {
  it("keeps a tiny prose ornament at its intrinsic width", () => {
    render(
      <MemoizedImage
        src="https://cdn.example.com/ornament.jpg"
        alt="Three-dot section break"
        onImageClick={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("img", { name: "Three-dot section break" }),
    ).toHaveStyle({
      width: "auto",
      maxWidth: "100%",
      height: "auto",
    });
  });
});
