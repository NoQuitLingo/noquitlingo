import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ReadingContentReviewSidebar } from "./ReadingContentReviewSidebar";

describe("ReadingContentReviewSidebar", () => {
  it("renders the review-target agenda and saved lookup status", () => {
    const html = renderToString(
      <ReadingContentReviewSidebar
        isMobileOpen={false}
        isReviewSessionLoading={false}
        isReviewSubmitting={false}
        reviewSessionId={22}
        savedLookupCount={2}
        title="Chapter One"
        targets={[
          {
            key: '[0,"phrase","aptly titled"]',
            text: "aptly titled",
            queryType: "phrase",
            sentenceText: "It was aptly titled.",
            sentenceIndex: 0,
            wasLookedUpAgain: true,
          },
        ]}
        onComplete={vi.fn()}
        onJumpToSentence={vi.fn()}
        onMobileOpenChange={vi.fn()}
      />,
    );

    expect(html).toContain("Review targets");
    expect(html).toContain("aptly titled");
    expect(html).toContain("Looked up again");
    expect(html.replaceAll("<!-- -->", "")).toContain(
      "2 lookups saved this session",
    );
    expect(html).toContain("Complete &amp; Next");
    expect(html).toContain("saved immediately");
    expect(html).not.toContain("Abandon");
    expect(html).toContain("Open article review panel");
  });

  it("disables completion when the review session is unavailable", () => {
    const html = renderToString(
      <ReadingContentReviewSidebar
        isMobileOpen
        isReviewSessionLoading={false}
        isReviewSubmitting={false}
        reviewSessionId={null}
        savedLookupCount={1}
        title="Chapter One"
        targets={[
          {
            key: '[0,"word","opaque"]',
            text: "opaque",
            queryType: "word",
            sentenceText: "The rule was opaque.",
            sentenceIndex: 0,
            wasLookedUpAgain: false,
          },
        ]}
        onComplete={vi.fn()}
        onJumpToSentence={vi.fn()}
        onMobileOpenChange={vi.fn()}
      />,
    );

    expect(html).not.toContain("Clear all");
    expect(html).not.toContain("Remove from this review");
    expect(html.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(1);
  });

  it("anchors the desktop panel below chrome without the old hard-coded toolbar offset", () => {
    const html = renderToString(
      <ReadingContentReviewSidebar
        isMobileOpen
        isReviewSessionLoading={false}
        isReviewSubmitting={false}
        reviewSessionId={22}
        savedLookupCount={0}
        title="Chapter One"
        targets={[]}
        onComplete={vi.fn()}
        onJumpToSentence={vi.fn()}
        onMobileOpenChange={vi.fn()}
      />,
    );

    expect(html).toContain(
      "lg:top-[calc(var(--lumoralingo-titlebar-height,0px)+5rem)]",
    );
    expect(html).toContain("lg:bottom-4");
    expect(html).toContain("lg:left-4");
    expect(html).toContain("lg:right-auto");
    expect(html).toContain("lg:w-72");
    expect(html).toContain("lg:rounded-2xl");
    expect(html).not.toContain("lg:right-0");
    expect(html).not.toContain("lg:w-[21rem]");
    expect(html).not.toContain("xl:w-[23rem]");
    expect(html).not.toContain("+8.25rem");
  });
});
