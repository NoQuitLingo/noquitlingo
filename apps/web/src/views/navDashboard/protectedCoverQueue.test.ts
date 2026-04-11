import { describe, expect, it } from "vitest";

import { releaseQueuedProtectedCovers } from "@lumoralingo/shared";

describe("releaseQueuedProtectedCovers", () => {
  it("releases cancelled queued covers that never finished downloading", () => {
    const queued = new Set(["cover-a", "cover-b"]);

    releaseQueuedProtectedCovers(queued, ["cover-a", "cover-b"], {
      "cover-a": "file:///cover-a.img",
    });

    expect(queued.has("cover-a")).toBe(true);
    expect(queued.has("cover-b")).toBe(false);
  });
});
