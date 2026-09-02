import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { WeakPointsSurface } from "./WeakPointsView";

const baseProps = {
  loading: false,
  loadingMore: false,
  error: null,
  loadMoreError: null,
  items: [],
  total: 0,
  hasMore: false,
  typeFilter: "all" as const,
  sort: "recent" as const,
  query: "",
  openMenu: null,
  expandedItems: new Set<string>(),
  expandedContexts: new Set<string>(),
  onBack: vi.fn(),
  onQueryChange: vi.fn(),
  onTypeFilterChange: vi.fn(),
  onSortChange: vi.fn(),
  onOpenMenuChange: vi.fn(),
  onToggleItemExpanded: vi.fn(),
  onToggleContextExpanded: vi.fn(),
  onToggleExpandAll: vi.fn(),
  onRetry: vi.fn(),
  onLoadMore: vi.fn(),
};

describe("WeakPointsSurface recovery", () => {
  it("offers a retry for an initial load failure", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(
      <WeakPointsSurface
        {...baseProps}
        error="We couldn't load your weak points. Try again."
        onRetry={onRetry}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "We couldn't load your weak points. Try again.",
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("does not expose raw source identifiers in context details", () => {
    render(
      <WeakPointsSurface
        {...baseProps}
        items={[
          {
            text: "opaque",
            item_type: "word",
            encounter_count: 2,
            source_types: ["reading"],
            in_review_queue: false,
            review_count: 0,
            sample_contexts: [
              {
                source_type: "reading",
                source_id: "C:\\private\\book.epub?token=secret",
                context_sentence: "The rule was opaque.",
                seen_at: "2026-01-01T00:00:00Z",
              },
            ],
          },
        ]}
        total={1}
        expandedItems={new Set(["word:opaque"])}
      />,
    );

    expect(screen.getByText("The rule was opaque.")).toBeVisible();
    expect(screen.queryByText(/private|token=secret/i)).toBeNull();
  });
});
