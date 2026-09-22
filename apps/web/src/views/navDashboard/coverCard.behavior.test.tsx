import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CoverCard } from "./coverCard";

const fixture = vi.hoisted(() => ({
  status: "loading",
  uri: null as string | null,
  failed: vi.fn(() => false),
}));

vi.mock("../../hooks/useWebCachedImage", () => ({
  useWebCachedImage: () => ({
    data: { status: fixture.status, uri: fixture.uri },
    actions: { failed: fixture.failed },
  }),
}));

const book = {
  id: "rss-mexican-dishes",
  title: "101 Mexican Dishes",
  subtitle: "Audiobook",
  coverGlyph: "1M",
  coverTone: "from-action-primary-bg/20 to-status-info-fg/20",
  coverImage: "/api/content/audiobook/books/rss-mexican-dishes/cover",
  sourceType: "audiobook",
};

beforeEach(() => {
  fixture.status = "loading";
  fixture.uri = null;
  fixture.failed.mockReset().mockReturnValue(false);
});

describe("audiobook cover fallback", () => {
  it.each(["unavailable", "denied"])(
    "shows the generated cover on cache %s without a DOM image error",
    (status) => {
      fixture.status = status;
      const onCoverReady = vi.fn();
      const { container } = render(
        <CoverCard
          item={book}
          showLoadingSkeleton
          onCoverReady={onCoverReady}
        />,
      );

      expect(screen.getByText(book.title)).toBeVisible();
      expect(
        container.querySelector("[data-cover-loading-skeleton]"),
      ).toBeNull();
      expect(container.querySelector("img")).not.toBeVisible();
      expect(onCoverReady).toHaveBeenCalled();
    },
  );

  it("keeps the image mounted and restores real artwork after a terminal image error", async () => {
    fixture.uri = "blob:cover";
    const view = render(<CoverCard item={book} />);
    const image = view.container.querySelector("img")!;
    expect(screen.queryByText(book.title)).toBeNull();

    fireEvent.error(image);
    expect(screen.getByText(book.title)).toBeVisible();
    expect(view.container.querySelector("img")).toBe(image);

    Object.defineProperty(image, "naturalWidth", {
      configurable: true,
      value: 120,
    });
    fireEvent.load(image);
    await waitFor(() => expect(screen.queryByText(book.title)).toBeNull());
    expect(image).toBeVisible();
  });

  it("does not replace an image while its cache owner is retrying", () => {
    fixture.uri = "blob:stale-cover";
    fixture.failed.mockReturnValue(true);
    const { container } = render(<CoverCard item={book} />);
    fireEvent.error(container.querySelector("img")!);
    expect(screen.queryByText(book.title)).toBeNull();
  });

  it("does not carry a failed cover into a replacement artwork URL", () => {
    fixture.status = "unavailable";
    const view = render(<CoverCard item={book} showLoadingSkeleton />);
    expect(screen.getByText(book.title)).toBeVisible();

    fixture.status = "loading";
    view.rerender(
      <CoverCard
        item={{ ...book, coverImage: `${book.coverImage}?v=2` }}
        showLoadingSkeleton
      />,
    );
    expect(screen.queryByText(book.title)).toBeNull();
    expect(
      view.container.querySelector("[data-cover-loading-skeleton]"),
    ).not.toBeNull();
  });

  it("uses the generated cover when no artwork URL exists", () => {
    const { container } = render(
      <CoverCard item={{ ...book, coverImage: undefined }} />,
    );
    expect(screen.getByText(book.title)).toBeVisible();
    expect(container.querySelector("img")).toBeNull();
  });
});
