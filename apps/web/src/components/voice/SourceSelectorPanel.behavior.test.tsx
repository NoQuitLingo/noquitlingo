import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SourceSelectorPanel } from "./SourceSelectorPanel";

describe("SourceSelectorPanel", () => {
  it("does not expose a built-in vocabulary source when no books are available", () => {
    render(
      <SourceSelectorPanel
        bookRange={{ start: null, end: null }}
        books={[]}
        isEpubMode={false}
        isRssMode={false}
        rssUrl=""
        selectedBook=""
        onBookRangeChange={vi.fn()}
        onModeChange={vi.fn()}
        onRssUrlChange={vi.fn()}
        onSelectedBookChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("group", { name: "Content Source" })).toBeVisible();
    expect(screen.queryByText("Vocabulary Source")).not.toBeInTheDocument();
    expect(screen.queryByText(/COCA|CET-/i)).not.toBeInTheDocument();
  });
});
