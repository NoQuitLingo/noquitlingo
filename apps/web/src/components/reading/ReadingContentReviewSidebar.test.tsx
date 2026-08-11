import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ReadingContentReviewSidebar } from "./ReadingContentReviewSidebar";

describe("ReadingContentReviewSidebar", () => {
  it("renders collected unclear items and completion controls", () => {
    const html = renderToString(
      <ReadingContentReviewSidebar
        isMobileOpen={false}
        isReviewSessionLoading={false}
        isReviewSubmitting={false}
        reviewSessionId={22}
        reviewSignalCount={2}
        title="Chapter One"
        orderedLookupItems={[
          {
            key: "epub:book:0:0:aptly titled",
            text: "aptly titled",
            sentence: "It was aptly titled.",
            sentenceIndex: 0,
            sourceId: "epub:book:0",
            createdAt: "2026-06-12T00:00:00Z",
            count: 1,
          },
        ]}
        onComplete={vi.fn()}
        onJumpToSentence={vi.fn()}
        onMobileOpenChange={vi.fn()}
      />,
    );

    expect(html).toContain("Unclear words and phrases");
    expect(html).toContain("aptly titled");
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
        reviewSignalCount={1}
        title="Chapter One"
        orderedLookupItems={[
          {
            key: "epub:book:0:0:opaque",
            text: "opaque",
            sentence: "The rule was opaque.",
            sentenceIndex: 0,
            sourceId: "epub:book:0",
            createdAt: "2026-06-12T00:00:00Z",
            count: 1,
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
        reviewSignalCount={0}
        title="Chapter One"
        orderedLookupItems={[]}
        onComplete={vi.fn()}
        onJumpToSentence={vi.fn()}
        onMobileOpenChange={vi.fn()}
      />,
    );

    expect(html).toContain(
      "lg:top-[calc(var(--lumoralingo-titlebar-height,0px)+5rem)]",
    );
    expect(html).toContain("lg:bottom-4");
    expect(html).toContain("lg:rounded-l-2xl");
    expect(html).not.toContain("+8.25rem");
  });
});
