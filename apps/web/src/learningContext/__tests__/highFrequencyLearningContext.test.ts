import { describe, expect, it } from "vitest";

import { shouldPublishLearningContextUpdate } from "../throttleLearningContextUpdate";

describe("shouldPublishLearningContextUpdate", () => {
  it("publishes changed signatures immediately", () => {
    expect(
      shouldPublishLearningContextUpdate("a", "b", 100, 99, 1000),
    ).toBe(true);
  });

  it("throttles unchanged signatures until the interval elapses", () => {
    expect(
      shouldPublishLearningContextUpdate("a", "a", 200, 0, 1000),
    ).toBe(false);
    expect(
      shouldPublishLearningContextUpdate("a", "a", 1000, 0, 1000),
    ).toBe(true);
  });
});
