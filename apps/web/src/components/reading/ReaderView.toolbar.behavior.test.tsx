import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import ReaderView from "./ReaderView";

class IntersectionObserverMock {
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

const renderReader = ({
  reviewWorkspaceHeader,
  setShowWordlistHighlights = vi.fn(),
  wordbookSize = 24,
}: {
  reviewWorkspaceHeader?: ReactNode;
  setShowWordlistHighlights?: (show: boolean) => void;
  wordbookSize?: number;
} = {}) =>
  render(
    <MemoryRouter>
      <ReaderView
        article={{
          id: "epub:book:1",
          source_type: "epub",
          title: "Test Article",
          blocks: [],
          sentences: ["A short sentence."],
          sentence_count: 1,
          metadata: {
            content_profile: "prose",
            progress_unit: "sentence",
            toc: [
              {
                id: "chapter-1",
                title: "Chapter 1",
                source_id: "epub:book:1",
              },
            ],
          },
        }}
        visibleCount={1}
        setVisibleCount={() => undefined}
        showWordlistHighlights={false}
        setShowWordlistHighlights={setShowWordlistHighlights}
        wordbookSize={wordbookSize}
        selectedWord={null}
        onWordClick={() => undefined}
        markerModeEnabled={false}
        setMarkerModeEnabled={() => undefined}
        onBackToLibrary={() => undefined}
        onBookComplete={() => undefined}
        onImageClick={() => undefined}
        reviewWorkspaceHeader={reviewWorkspaceHeader}
      />
    </MemoryRouter>,
  );

describe("ReaderView toolbar", () => {
  it("keeps the wordbook highlight toggle without match-count status", async () => {
    const user = userEvent.setup();
    const setShowWordlistHighlights = vi.fn();
    renderReader({ setShowWordlistHighlights });

    expect(screen.queryByText(/^Wordbook$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/matches in article/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/No wordbook imported/i)).not.toBeInTheDocument();

    const actions = screen.getByRole("group", { name: "Reader actions" });
    expect(actions).toHaveClass("ms-auto");

    const toggle = within(actions).getByRole("button", {
      name: "Toggle wordbook highlights",
    });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(
      within(actions).getByRole("button", { name: "Marker mode off" }),
    ).toBeInTheDocument();
    expect(
      within(actions).getByRole("button", { name: /TOC/i }),
    ).toBeInTheDocument();
    expect(
      within(actions).queryByRole("button", {
        name: /mark remaining as known|sweep/i,
      }),
    ).not.toBeInTheDocument();

    await user.click(toggle);
    expect(setShowWordlistHighlights).toHaveBeenCalledWith(true);
  });

  it("uses a wider readable measure for non-virtualized text", () => {
    const { container } = renderReader({ wordbookSize: 0 });

    const article = container.querySelector("article");
    expect(article).toHaveClass("max-w-3xl");
    expect(article).not.toHaveClass("max-w-2xl");
  });

  it("reserves the fixed review sidebar rail for non-virtualized reading", () => {
    const { container } = renderReader({
      reviewWorkspaceHeader: <div>Article Review</div>,
      wordbookSize: 0,
    });

    const article = container.querySelector("main");
    expect(article).toHaveClass("lg:ps-[20rem]");
    expect(article).not.toHaveClass("lg:pe-[21rem]", "xl:pe-[23rem]");
  });
});
