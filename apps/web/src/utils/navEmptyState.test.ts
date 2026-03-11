import { describe, expect, it } from "vitest";
import { isNavFullyEmpty } from "./navEmptyState";

describe("isNavFullyEmpty", () => {
  it("returns true when continue and collections are empty", () => {
    expect(
      isNavFullyEmpty({
        continueItemsCount: 0,
        collectionCounts: { reading: 0, podcast: 0, audiobook: 0 },
      }),
    ).toBe(true);
  });

  it("returns false when any collection has items", () => {
    expect(
      isNavFullyEmpty({
        continueItemsCount: 0,
        collectionCounts: { reading: 1, podcast: 0, audiobook: 0 },
      }),
    ).toBe(false);
  });

  it("returns false when continue has items", () => {
    expect(
      isNavFullyEmpty({
        continueItemsCount: 1,
        collectionCounts: { reading: 0, podcast: 0, audiobook: 0 },
      }),
    ).toBe(false);
  });
});
