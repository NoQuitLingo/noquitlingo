import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  NavCollectionsLoadingSkeleton,
  NavDashboardLoadingSkeleton,
  NavSourceCardsLoadingSkeleton,
} from "./NavDashboardSkeleton";

describe("NavDashboardSkeleton", () => {
  it("renders a full home skeleton with continue and collection placeholders", () => {
    const html = renderToStaticMarkup(<NavDashboardLoadingSkeleton />);

    expect(html).toContain("Loading home dashboard");
    expect(html).toContain('data-skeleton-section="continue"');
    expect(html).toContain('data-skeleton-section="collections"');
    expect(html).toContain('data-skeleton-sheen="true"');
    expect(html).toContain('data-skeleton-animation="shimmer"');
    expect(html).toContain("animate-skeleton-shimmer");
    expect(html).not.toContain("cover-reveal-points");
    expect(html).not.toContain("Explore Collections");
    expect(html).not.toContain("Preparing dashboard");
    expect(html).not.toContain("Loading your recent progress");
  });

  it("renders home collection placeholders without falling back to a spinner", () => {
    const html = renderToStaticMarkup(<NavCollectionsLoadingSkeleton />);

    expect(html).toContain("Loading source collections");
    expect(html).not.toContain("animate-spin");
  });

  it("renders source-card placeholders separately from home collection placeholders", () => {
    const html = renderToStaticMarkup(<NavSourceCardsLoadingSkeleton />);

    expect(html).toContain("Loading sources");
    expect(html).toContain("grid-cols-2");
    expect(html).not.toContain("Loading source collections");
    expect(html).not.toContain("animate-spin");
  });
});
