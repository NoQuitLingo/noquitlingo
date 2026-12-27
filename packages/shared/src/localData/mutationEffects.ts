import type { ApiMutation } from "@noquitlingo/api";
import {
  cacheDomainsForMutation,
  isReadingBookmarkMutation,
} from "../clientCache/mutationInvalidation";
import type { CacheDomain } from "../clientCache/types";

/** Cache domains describe server effects, not local feature IDs. Keep their
 * shared readers explicit; notably, all Review hub projections belong to learning.
 * user-state-preview is still a conservative union until its effects are finer. */
const featuresByDomain = {
  navigation: ["navigation", "library"],
  "podcast-catalog": ["podcast", "podcast-lists"],
  "player-core": ["audio-content"],
  "reading-core": ["reading", "learning"],
  dictionary: ["saved-results"],
  statistics: ["statistics"],
  "visual-content": ["visual-reading"],
  "ocr-result": ["visual-reading"],
  "review-preview": ["learning", "podcast-clips"],
  "user-state-preview": [
    "navigation",
    "library",
    "podcast",
    "podcast-lists",
    "learning",
    "vocabulary",
  ],
} satisfies Record<CacheDomain, readonly string[]>;

export function localFeaturesForMutation(
  event: Pick<ApiMutation, "method" | "path" | "contentProgress">,
): string[] {
  // The Navigation owner refreshes Continue and attested preparation targets.
  if (isReadingBookmarkMutation(event)) return [];
  return [
    ...new Set(
      cacheDomainsForMutation(event).flatMap(
        (domain) => featuresByDomain[domain],
      ),
    ),
  ];
}
