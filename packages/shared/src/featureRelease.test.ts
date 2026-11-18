import { afterEach, describe, expect, it } from "vitest";
import {
  featureReleaseStatus,
  filterNavigationContinueItems,
  filterNavigationSummary,
  isFeatureEnabled,
  isNavigationCollectionEnabled,
  type FeatureReleaseStatus,
} from "./featureRelease";
import type {
  NavigationContinueItem,
  NavigationSummary,
} from "./clientCache/resources/navigation";

const initialStatus = featureReleaseStatus.comics;
afterEach(() => Object.assign(featureReleaseStatus, { comics: initialStatus }));

describe("feature release", () => {
  it.each([
    ["hidden", false, false],
    ["hidden", true, false],
    ["beta", false, false],
    ["beta", true, true],
    ["public", false, true],
    ["public", true, true],
  ] as [FeatureReleaseStatus, boolean, boolean][])(
    "%s with Beta %s is enabled: %s",
    (status, beta, enabled) => {
      Object.assign(featureReleaseStatus, { comics: status });
      expect(isFeatureEnabled("comics", beta)).toBe(enabled);
      expect(isNavigationCollectionEnabled("visual-reading", beta)).toBe(
        enabled,
      );
      expect(isNavigationCollectionEnabled("reading", beta)).toBe(true);
    },
  );

  it("filters restored data without altering cached summaries or removing PDF continue items", () => {
    const summary: NavigationSummary = {
      schema_version: "1.0",
      collections: {
        reading: { count: 1, previews: [] },
        audiobook: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        "visual-reading": {
          count: 3,
          previews: [
            {
              id: "comic:one",
              item_id: "one",
              source_type: "comic",
              title: "Comic",
            },
          ],
        },
      },
    };
    const records = ["comic", "pdf"].map((source_type) => ({
      id: source_type,
      content_id: "one",
      source_type,
      mode: "visual_reading",
      title: source_type,
      path: `/${source_type}/one`,
    })) as NavigationContinueItem[];
    const visible = filterNavigationSummary(summary, false)!;
    expect(visible.collections["visual-reading"]).toEqual({
      count: 0,
      previews: [],
    });
    expect(visible.collections.reading).toBe(summary.collections.reading);
    expect(filterNavigationContinueItems(records, false)).toEqual([records[1]]);
    expect(summary.collections["visual-reading"].count).toBe(3);
    expect(filterNavigationSummary(summary, true)).toBe(summary);
    expect(filterNavigationContinueItems(records, true)).toEqual(records);
  });
});
