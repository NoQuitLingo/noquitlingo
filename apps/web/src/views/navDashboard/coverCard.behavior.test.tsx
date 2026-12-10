import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ImgHTMLAttributes } from "react";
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
    markCoverDisplayed: () => {},
    wasCoverDisplayed: false,
  }),
}));

vi.mock("../../components/podcast/PodcastArtworkImage", () => ({
  default: (props: ImgHTMLAttributes<HTMLImageElement>) => (
    <img {...props} data-podcast-artwork-queue="true" />
  ),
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

describe("cover loading and state", () => {
  it("uses Four Points for library reveals without changing Home card loaders", () => {
    const view = render(<CoverCard item={book} revealOnLoad />);
    expect(view.container.querySelectorAll(".cover-reveal-point")).toHaveLength(
      4,
    );
    expect(
      view.container.querySelector("[data-cover-loading-skeleton]"),
    ).toBeNull();

    view.rerender(<CoverCard item={book} showLoadingSkeleton />);
    expect(view.container.querySelector(".cover-reveal-points")).toBeNull();
    expect(
      view.container.querySelector(
        "[data-cover-loading-skeleton] .animate-skeleton-shimmer",
      ),
    ).not.toBeNull();
  });
  it.each(["normal", "high"] as const)(
    "uses the correct %s image priority",
    (priority) => {
      const { container } = render(
        <CoverCard
          item={book}
          imagePriority={priority === "high" ? "high" : undefined}
        />,
      );
      const image = container.querySelector("img")!;
      expect(image).toHaveAttribute(
        "loading",
        priority === "high" ? "eager" : "lazy",
      );
      expect(image).toHaveAttribute("decoding", "async");
      if (priority === "high")
        expect(image).toHaveAttribute("fetchpriority", "high");
    },
  );
  it("selects the podcast artwork loader", () => {
    const { container } = render(
      <CoverCard item={{ ...book, sourceType: "podcast" }} />,
    );
    expect(
      container.querySelector("[data-podcast-artwork-queue]"),
    ).not.toBeNull();
  });
  it("omits the type in the Audiobooks collection and retains it in Continue", () => {
    const view = render(
      <CoverCard item={{ ...book, collectionId: "audiobook" }} />,
    );
    expect(screen.queryByText("AUDIOBOOK")).toBeNull();

    view.rerender(
      <CoverCard item={{ ...book, sourceCollectionId: "audiobook" }} />,
    );
    expect(screen.getByText("AUDIOBOOK")).toBeVisible();
  });

  it("identifies a problem cover", () => {
    render(
      <CoverCard item={{ ...book, isProblem: true, coverImage: undefined }} />,
    );
    expect(screen.getByText("FAILED")).toBeVisible();
  });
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
