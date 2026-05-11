import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  NavDashboardLoadingSkeleton,
  NavSourcesLoadingSkeleton,
} from "./NavDashboardSkeleton";

describe("NavDashboardSkeleton", () => {
  it("renders a full home skeleton with continue and collection placeholders", () => {
    const html = renderToStaticMarkup(<NavDashboardLoadingSkeleton />);

    expect(html).toContain("Loading home dashboard");
    expect(html).toContain("data-skeleton-section=\"continue\"");
    expect(html).toContain("data-skeleton-section=\"collections\"");
    expect(html).toContain("data-skeleton-sheen=\"true\"");
    expect(html).toContain("data-skeleton-animation=\"shimmer\"");
    expect(html).toContain("animate-skeleton-shimmer");
    expect(html).not.toContain("Preparing dashboard");
    expect(html).not.toContain("Loading your recent progress");
  });

  it("renders source placeholders without falling back to a spinner", () => {
    const html = renderToStaticMarkup(<NavSourcesLoadingSkeleton />);

    expect(html).toContain("Loading source collections");
    expect(html).not.toContain("animate-spin");
  });
});
