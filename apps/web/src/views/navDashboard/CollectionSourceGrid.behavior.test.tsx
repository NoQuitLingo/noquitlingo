import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CollectionSourceGrid } from "./CollectionSourceGrid";
import type { CollectionRenderer } from "./collectionRenderers";
import type { SourceCard } from "./types";

const renderer: CollectionRenderer = {
  LoadingSkeleton: () => <div>Loading sources</div>,
};

const comicSource: SourceCard = {
  id: "comic:tokyo-ghost-01",
  sourceType: "comic",
  itemId: "tokyo-ghost-01",
  collectionId: "visual-reading",
  title: "Tokyo Ghost - 01 The Atomic Garden",
  subtitle: "EPUB comic",
  summary: "Image-based story with saved page progress.",
  stat: "141 pages",
  coverGlyph: "TG",
  coverTone:
    "from-action-primary-bg/20 via-action-secondary-bg/20 to-status-info-fg/20",
  coverImage: "https://example.com/tokyo-ghost.jpg",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CollectionSourceGrid", () => {
  it("keeps the icon-only back action in the collection header", () => {
    const onBack = vi.fn();

    render(
      <CollectionSourceGrid
        collectionDescription="Image-based stories and comics with saved page progress."
        collectionTitle="Visual Reading"
        emptyContent={null}
        error={null}
        loading={false}
        onBack={onBack}
        onOpenSource={vi.fn()}
        onRetry={vi.fn()}
        renderer={renderer}
        sources={[comicSource]}
        sourcesLoaded={true}
      />,
    );

    const backButton = screen.getByRole("button", {
      name: "Back to Collections",
    });
    const header = backButton.closest("header");

    expect(header).not.toBeNull();
    expect(
      within(header as HTMLElement).getByRole("heading", {
        name: "Visual Reading",
      }),
    ).toBeVisible();
    const description = screen.getByText(
      "Image-based stories and comics with saved page progress.",
    );
    expect(description).toBeVisible();
    expect(description.parentElement).toBe(header);
    expect(screen.queryByText("Back to Collections")).not.toBeInTheDocument();

    fireEvent.click(backButton);

    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("keeps Visual Reading comic titles readable with two desktop lines", () => {
    render(
      <CollectionSourceGrid
        collectionDescription="Image-based stories and comics with saved page progress."
        collectionTitle="Visual Reading"
        emptyContent={null}
        error={null}
        loading={false}
        onBack={vi.fn()}
        onOpenSource={vi.fn()}
        onRetry={vi.fn()}
        renderer={renderer}
        sources={[comicSource]}
        sourcesLoaded={true}
      />,
    );

    const title = screen.getByText("Tokyo Ghost - 01 The Atomic Garden");

    expect(title.className).toContain("line-clamp-2");
    expect(title.className).toContain("sm:line-clamp-2");
    expect(title.className).not.toContain("sm:line-clamp-1");
  });

  it("exposes the full Visual Reading comic title on hover", () => {
    render(
      <CollectionSourceGrid
        collectionDescription="Image-based stories and comics with saved page progress."
        collectionTitle="Visual Reading"
        emptyContent={null}
        error={null}
        loading={false}
        onBack={vi.fn()}
        onOpenSource={vi.fn()}
        onRetry={vi.fn()}
        renderer={renderer}
        sources={[comicSource]}
        sourcesLoaded={true}
      />,
    );

    const card = screen.getByRole("button", {
      name: /tokyo ghost - 01 the atomic garden/i,
    });

    expect(card).toHaveAttribute("title", "Tokyo Ghost - 01 The Atomic Garden");
  });

  it("loads another page when the pagination sentinel enters the viewport", () => {
    let observerCallback: IntersectionObserverCallback | null = null;
    class MockIntersectionObserver {
      readonly root = null;
      readonly rootMargin = "";
      readonly thresholds = [0];
      disconnect = vi.fn();
      observe = vi.fn();
      takeRecords = () => [];
      unobserve = vi.fn();

      constructor(callback: IntersectionObserverCallback) {
        observerCallback = callback;
      }
    }
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    const onLoadMore = vi.fn();

    render(
      <CollectionSourceGrid
        collectionDescription="Image-based stories and comics with saved page progress."
        collectionTitle="Visual Reading"
        emptyContent={null}
        error={null}
        hasMore
        loading={false}
        onBack={vi.fn()}
        onLoadMore={onLoadMore}
        onOpenSource={vi.fn()}
        onRetry={vi.fn()}
        renderer={renderer}
        sources={[comicSource]}
        sourcesLoaded={true}
      />,
    );

    expect(observerCallback).not.toBeNull();
    act(() => {
      observerCallback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });

    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("renders card actions without opening the source", () => {
    const openSource = vi.fn();
    const actionClick = vi.fn((event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
    });

    render(
      <CollectionSourceGrid
        collectionDescription="Image-based stories and comics with saved page progress."
        collectionTitle="Visual Reading"
        emptyContent={null}
        error={null}
        loading={false}
        onBack={vi.fn()}
        onOpenSource={openSource}
        onRetry={vi.fn()}
        renderer={renderer}
        renderCardActions={() => (
          <button type="button" onClick={actionClick}>
            OCR actions
          </button>
        )}
        renderCardOverlay={() => <div>OCR 40%</div>}
        sources={[comicSource]}
        sourcesLoaded={true}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /ocr actions/i }));

    expect(actionClick).toHaveBeenCalledTimes(1);
    expect(openSource).not.toHaveBeenCalled();
    expect(screen.getByText("OCR 40%")).toBeInTheDocument();
  });
});
