import { describe, expect, it } from "vitest";

import { buildNavActivityContribution } from "./buildNavActivityContribution";

describe("buildNavActivityContribution", () => {
  it("projects backend errors as a Boolean without retaining their text", () => {
    const contribution = buildNavActivityContribution({
      view: "home",
      error: "Provider failed with private backend details",
      updatedAt: "2026-08-24T00:00:00.000Z",
    });

    expect(contribution.state).toMatchObject({
      type: "navigation",
      error: true,
    });
    expect(JSON.stringify(contribution)).not.toContain(
      "Provider failed with private backend details",
    );
  });
});
