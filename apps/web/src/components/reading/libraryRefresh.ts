interface RefreshReadingLibraryAfterExitParams {
  isContentReviewMode: boolean;
  selectedBookFilename: string | null | undefined;
  refreshArticleList: (bookFilename: string) => Promise<void>;
}

export async function refreshReadingLibraryAfterExit({
  isContentReviewMode,
  selectedBookFilename,
  refreshArticleList,
}: RefreshReadingLibraryAfterExitParams): Promise<void> {
  if (isContentReviewMode || !selectedBookFilename) {
    return;
  }

  await refreshArticleList(selectedBookFilename);
}
