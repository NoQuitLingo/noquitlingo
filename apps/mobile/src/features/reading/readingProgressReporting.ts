export const shouldImmediatelyFlushReadingAnchor = (
  index: number,
  total: number,
): boolean =>
  Number.isInteger(index) &&
  index >= 0 &&
  Number.isInteger(total) &&
  total > 0 &&
  index === total - 1;

export interface ReadingAnchorReportOptions {
  immediate?: boolean;
}

export const reportReadingAnchor = ({
  index,
  total,
  suppressed,
  isContentReviewMode,
  report,
}: {
  index: number;
  total: number;
  suppressed: boolean;
  isContentReviewMode: boolean;
  report: (index: number, options: ReadingAnchorReportOptions) => void;
}): boolean => {
  if (suppressed || isContentReviewMode) {
    return false;
  }

  report(index, {
    immediate: shouldImmediatelyFlushReadingAnchor(index, total),
  });
  return true;
};

type ReadingAnchorPublisher = {
  publishCurrentAnchor: () => void;
};

export const settleReadingRestore = ({
  isPageReader,
  setProgressSuppressed,
  setRestorePhase,
  proseRenderer,
  pageRenderer,
}: {
  isPageReader: boolean;
  setProgressSuppressed: (suppressed: boolean) => void;
  setRestorePhase: () => void;
  proseRenderer: ReadingAnchorPublisher | null;
  pageRenderer: ReadingAnchorPublisher | null;
}): void => {
  setProgressSuppressed(false);
  setRestorePhase();
  if (isPageReader) {
    pageRenderer?.publishCurrentAnchor();
  } else {
    proseRenderer?.publishCurrentAnchor();
  }
};

export const flushReadingOnBlur = ({
  flushProgress,
  flushActivity,
}: {
  flushProgress: () => Promise<void>;
  flushActivity: () => Promise<void>;
}): void => {
  void flushProgress();
  void flushActivity();
};
