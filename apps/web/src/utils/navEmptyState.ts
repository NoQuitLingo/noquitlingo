export type NavEmptyStateInput = {
  continueItemsCount: number;
  collectionCounts: {
    reading: number;
    podcast: number;
    audiobook: number;
  };
};

export const isNavFullyEmpty = (input: NavEmptyStateInput) => {
  const { continueItemsCount, collectionCounts } = input;
  if (continueItemsCount > 0) return false;
  return (
    collectionCounts.reading === 0 &&
    collectionCounts.podcast === 0 &&
    collectionCounts.audiobook === 0
  );
};
