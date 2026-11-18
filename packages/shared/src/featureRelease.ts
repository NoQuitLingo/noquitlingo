import type {
  NavigationCollection,
  NavigationContinueItem,
  NavigationSummary,
} from "./clientCache/resources/navigation";

export type FeatureReleaseStatus = "hidden" | "beta" | "public";
export type FeatureId = "comics";

export const featureReleaseStatus: Readonly<
  Record<FeatureId, FeatureReleaseStatus>
> = { comics: "beta" };

export function isFeatureEnabled(
  feature: FeatureId,
  betaEnabled: boolean,
): boolean {
  const status = featureReleaseStatus[feature];
  return status === "public" || (status === "beta" && betaEnabled === true);
}

export function isNavigationCollectionEnabled(
  collection: NavigationCollection,
  betaEnabled: boolean,
): boolean {
  return (
    collection !== "visual-reading" || isFeatureEnabled("comics", betaEnabled)
  );
}

/** Display projection only. Keep the complete cache contract and stored data intact. */
export function filterNavigationSummary(
  summary: NavigationSummary | null,
  betaEnabled: boolean,
): NavigationSummary | null {
  if (!summary || isFeatureEnabled("comics", betaEnabled)) return summary;
  return {
    ...summary,
    collections: {
      ...summary.collections,
      "visual-reading": { count: 0, previews: [] },
    },
  };
}

export function filterNavigationContinueItems<T extends NavigationContinueItem>(
  items: readonly T[],
  betaEnabled: boolean,
): T[] {
  // PDF uses visual_reading too; the content type owns feature identity.
  return items.filter(
    (item) =>
      item.source_type !== "comic" || isFeatureEnabled("comics", betaEnabled),
  );
}
