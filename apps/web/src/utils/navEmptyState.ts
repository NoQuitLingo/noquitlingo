export type NavEmptyStateInput = {
  continueItemsCount: number;
  collectionCounts: {
    reading: number;
    podcast: number;
    audiobook: number;
    "visual-reading"?: number;
  };
  hasDefaultVisibleCollection?: boolean;
};

export const isNavFullyEmpty = (input: NavEmptyStateInput) => {
  const { continueItemsCount, collectionCounts, hasDefaultVisibleCollection } = input;
  if (continueItemsCount > 0) return false;
  if (hasDefaultVisibleCollection) return false;
  return (
    collectionCounts.reading === 0 &&
    collectionCounts.podcast === 0 &&
    collectionCounts.audiobook === 0 &&
    (collectionCounts["visual-reading"] || 0) === 0
  );
};
