import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../ui";
import UnifiedArticleListView from "./UnifiedArticleListView";

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: () => ({ currentEpisode: null }),
}));

describe("UnifiedArticleListView", () => {
  beforeEach(() => {
    Element.prototype.scrollTo = vi.fn();
    window.scrollTo = vi.fn();
  });

  it("keeps completion in the group heading without repeating it on each card", () => {
    render(
      <ToastProvider>
        <MemoryRouter>
          <UnifiedArticleListView
            articles={[
              {
                source_id: "epub:book-one@u2:8",
                title: "Finished unit",
                status: "completed",
              },
            ]}
            books={[]}
            selectedBookId="book-one"
            onBookSelect={vi.fn()}
            onArticleSelect={vi.fn()}
          />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(screen.getByRole("heading", { name: /Completed/ })).toBeVisible();
    const card = screen.getByRole("button", { name: /Finished unit/ });
    expect(within(card).queryByText("Completed")).toBeNull();
    expect(within(card).getByText("Review")).toBeVisible();
  });

  it("groups EPUB units under official TOC section headings", () => {
    render(
      <ToastProvider>
        <MemoryRouter>
          <UnifiedArticleListView
            articles={[
              {
                index: 3,
                source_id: "epub:book-one@u2:3",
                title: "WHAT IS ECONOMICS?",
                status: "not_started",
              },
              {
                index: 4,
                source_id: "epub:book-one@u2:4",
                title: "STUDYING SCARCITY",
                status: "not_started",
              },
              {
                index: 8,
                source_id: "epub:book-one@u2:8",
                title: "TRADE-OFFS AND OPPORTUNITY COST",
                status: "completed",
              },
            ]}
            toc={[
              {
                id: "economics-choice",
                title: "Economics and Choice",
                source_id: "epub:book-one@u2:3",
                chapter_index: 3,
              },
              {
                id: "trade-offs",
                title: "Trade-Offs and Opportunity Cost",
                source_id: "epub:book-one@u2:8",
                chapter_index: 8,
              },
            ]}
            books={[]}
            selectedBookId="book-one"
            onBookSelect={vi.fn()}
            onArticleSelect={vi.fn()}
          />
        </MemoryRouter>
      </ToastProvider>,
    );

    const economicsSection = screen.getByRole("region", {
      name: "Economics and Choice",
    });
    expect(
      within(economicsSection).getByText("STUDYING SCARCITY"),
    ).toBeVisible();
    const tradeOffsSection = screen.getByRole("region", {
      name: "Trade-Offs and Opportunity Cost",
    });
    expect(
      within(tradeOffsSection).getByText("TRADE-OFFS AND OPPORTUNITY COST"),
    ).toBeVisible();
    expect(within(tradeOffsSection).getByText("Completed")).toBeVisible();
    expect(screen.queryByText("Chapter 1")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /recommend/i }),
    ).not.toBeInTheDocument();
  });
});
