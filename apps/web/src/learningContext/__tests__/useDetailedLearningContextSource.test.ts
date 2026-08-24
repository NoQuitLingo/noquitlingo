import { describe, expect, it } from "vitest";

import { buildDetailedLearningContextSurface } from "../useDetailedLearningContextSource";

describe("buildDetailedLearningContextSurface", () => {
  it("builds a domain-owned bounded generic focus", () => {
    const surface = buildDetailedLearningContextSurface(
      {
        ownerId: "web:source-library",
        domain: "library",
        kind: "library",
        title: "Source library",
        data: {
          query: "dawn",
          resultCount: 4,
          selectedSourceId: "source-1",
        },
      },
      "2026-08-24T12:00:00.000Z",
    );

    expect(surface).toMatchObject({
      id: "web:source-library",
      kind: "library",
      title: "Source library",
      priority: 40,
      updatedAt: "2026-08-24T12:00:00.000Z",
      focus: {
        type: "library",
        data: {
          query: "dawn",
          resultCount: 4,
          selectedSourceId: "source-1",
        },
      },
    });
  });
});
