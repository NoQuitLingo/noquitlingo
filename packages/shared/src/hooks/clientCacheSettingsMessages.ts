import type { MessageKey } from "@noquitlingo/i18n";
import type { ClientCacheClearTarget } from "./useClientCacheSettings";

export const CLIENT_CACHE_CATEGORY_MESSAGES: Record<
  ClientCacheClearTarget,
  MessageKey
> = {
  all: "settings:clientCache.categories.all",
  navigation: "settings:clientCache.categories.navigation",
  "podcast-catalog": "settings:clientCache.categories.podcast",
  "player-core": "settings:clientCache.categories.player",
  "reading-core": "settings:clientCache.categories.reading",
  dictionary: "settings:clientCache.categories.dictionary",
  statistics: "settings:clientCache.categories.statistics",
  "visual-content": "settings:clientCache.categories.visual",
  "ocr-result": "settings:clientCache.categories.ocr",
  "review-preview": "settings:clientCache.categories.review",
  "user-state-preview": "settings:clientCache.categories.progress",
  "cover-images": "settings:clientCache.categories.covers",
  "page-images": "settings:clientCache.categories.pages",
};

// Keep wording aligned with clientCacheRuntime and the all-cache clear in controls.
export function clientCacheClearMessage(
  target: ClientCacheClearTarget,
): MessageKey {
  return [
    "all",
    "navigation",
    "podcast-catalog",
    "player-core",
    "reading-core",
    "visual-content",
  ].includes(target)
    ? "settings:clientCache.confirmImages"
    : "settings:clientCache.confirm";
}
