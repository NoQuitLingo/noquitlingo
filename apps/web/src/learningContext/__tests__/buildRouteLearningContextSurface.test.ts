import { describe, expect, it } from "vitest";
import type { RouteLearningContextFocus } from "@lumoralingo/shared";

import { buildRouteLearningContextSurface } from "../buildRouteLearningContextSurface";

describe("buildRouteLearningContextSurface", () => {
  it("drops sensitive query params", () => {
    const surface = buildRouteLearningContextSurface({
      pathname: "/reading",
      search: "?source_id=article-1&access_token=secret",
    });

    expect(surface.focus?.type).toBe("route");
    if (surface.focus?.type !== "route") {
      throw new Error("Expected route focus");
    }
    const focus = surface.focus as RouteLearningContextFocus;
    expect(focus.pathname).toBe("/reading");
    expect(focus.routeKind).toBe("reading");
    expect(focus.search).toEqual({ source_id: "article-1" });
    expect(JSON.stringify(surface).toLowerCase()).not.toContain("access_token");
  });
});
