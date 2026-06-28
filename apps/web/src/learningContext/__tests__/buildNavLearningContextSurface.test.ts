import { describe, expect, it } from "vitest";
import type { NavLearningContextFocus } from "@lumoralingo/shared";

import { buildNavLearningContextSurface } from "../buildNavLearningContextSurface";

describe("buildNavLearningContextSurface", () => {
  it("builds bounded dashboard context without raw payload fields", () => {
    const surface = buildNavLearningContextSurface({
      view: "home",
      collections: [
        { id: "reading", title: "Reading", count: 4 },
        { id: "podcast", title: "Podcast", count: 2 },
      ],
      continueItems: Array.from({ length: 9 }, (_, index) => ({
        id: `continue-${index}`,
        title: `Continue ${index}`,
        type: "Reading",
        progress: 120,
        subtitle: "Ch 1",
      })),
      sourcePreviews: Array.from({ length: 12 }, (_, index) => ({
        id: `source-${index}`,
        title: `Source ${index}`,
        sourceType: "epub",
        summary: "Short summary",
        stat: "Ready",
        rawApiResponse: { token: "secret" },
      })) as never,
    });

    expect(surface.kind).toBe("nav");
    expect(surface.focus?.type).toBe("nav");
    if (surface.focus?.type !== "nav") {
      throw new Error("Expected nav focus");
    }
    const focus = surface.focus as NavLearningContextFocus;
    expect(focus.continueItems).toHaveLength(5);
    expect(focus.sourcePreviews).toHaveLength(8);
    expect(focus.continueItems[0]?.progress).toBe(100);
    expect(JSON.stringify(surface).toLowerCase()).not.toContain("rawapiresponse");
    expect(JSON.stringify(surface).toLowerCase()).not.toContain("token");
  });
});
