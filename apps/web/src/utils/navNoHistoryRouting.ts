export type NoHistorySourceType = "reading" | "podcast" | "audiobook";

export type DiscoverSourceTypeFilter =
  | "all"
  | "reading"
  | "podcast"
  | "audiobook";

export const getNoHistoryPrimaryPath = (
  sourceType: NoHistorySourceType,
): string => {
  if (sourceType === "reading") return "/reading";
  if (sourceType === "podcast") return "/podcast?from=nav&collection=podcast";
  return "/audiobook";
};

export const getNoHistoryQuickPath = (sourceType: NoHistorySourceType) => {
  if (sourceType === "podcast") {
    return "/podcast/search?from=nav&collection=podcast";
  }

  return `/sources?tab=discover&source_type=${sourceType}`;
};

export const parseDiscoverSourceType = (
  value: string | null,
): DiscoverSourceTypeFilter => {
  if (
    value === "all" ||
    value === "reading" ||
    value === "podcast" ||
    value === "audiobook"
  ) {
    return value;
  }
  return "all";
};
