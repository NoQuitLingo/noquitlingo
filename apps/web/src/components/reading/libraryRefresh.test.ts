import { describe, expect, it, vi } from "vitest";

import { refreshReadingLibraryAfterExit } from "./libraryRefresh";

describe("refreshReadingLibraryAfterExit", () => {
  it("refreshes the current book chapter list when returning to the library", async () => {
    const refreshArticleList = vi.fn(async () => {});

    await refreshReadingLibraryAfterExit({
      isContentReviewMode: false,
      selectedBookFilename: "book-1",
      refreshArticleList,
    });

    expect(refreshArticleList).toHaveBeenCalledTimes(1);
    expect(refreshArticleList).toHaveBeenCalledWith("book-1");
  });

  it("skips refresh while leaving content review mode", async () => {
    const refreshArticleList = vi.fn(async () => {});

    await refreshReadingLibraryAfterExit({
      isContentReviewMode: true,
      selectedBookFilename: "book-1",
      refreshArticleList,
    });

    expect(refreshArticleList).not.toHaveBeenCalled();
  });

  it("skips refresh when no book is selected", async () => {
    const refreshArticleList = vi.fn(async () => {});

    await refreshReadingLibraryAfterExit({
      isContentReviewMode: false,
      selectedBookFilename: null,
      refreshArticleList,
    });

    expect(refreshArticleList).not.toHaveBeenCalled();
  });
});
