export type NoHistorySourceType = "reading" | "podcast" | "audiobook";

export const getNoHistoryPrimaryPath = (
  sourceType: NoHistorySourceType,
): string => {
  if (sourceType === "reading") return "/reading";
  if (sourceType === "podcast") return "/podcast?from=nav&collection=podcast";
  return "/audiobook";
};

export const getNoHistoryQuickPath = getNoHistoryPrimaryPath;
