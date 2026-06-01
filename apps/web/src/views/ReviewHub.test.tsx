import { describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { renderToString } from "react-dom/server";

import ReviewHub from "./ReviewHub";

describe("ReviewHub", () => {
  it("renders review mode cards instead of a tabbed preview panel", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=reading"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: {
              dueCount: 2,
              items: [
                {
                  id: 1,
                  sentence_text: "Sentence preview",
                  source_id: "epub:book:0",
                },
              ],
            },
            reading: {
              dueCount: 1,
              totalCount: 2,
              items: [
                {
                  id: 12,
                  title: "Chapter 1",
                  subtitle: "Book",
                  content_scope_id: "epub:book:0",
                  current_stage: 1,
                  next_due_at: "2026-04-18T12:00:00Z",
                  metadata: {},
                },
              ],
            },
            podcast: {
              dueCount: 1,
              totalCount: 1,
              items: [
                {
                  id: 44,
                  title: "Episode 1",
                  subtitle: "Podcast",
                  content_scope_id: "podcast:episode:1",
                  current_stage: 0,
                  next_due_at: "2026-04-18T12:00:00Z",
                  metadata: {},
                },
              ],
            },
          }}
        />
      </MemoryRouter>,
    );

    expect(html).toContain("Choose a review mode");
    expect(html).toContain("Sentence Review");
    expect(html).toContain("Article Review");
    expect(html).toContain("Podcast Review");
    expect(html).toContain("Start sentence review");
    expect(html).toContain("Start article review");
    expect(html).toContain("Start podcast review");
    expect(html).toContain("Queue overview");
    expect(html).toContain("border-t border-border pt-4");
    expect(html).toContain("overflow-hidden rounded-2xl border border-border bg-surface-canvas/45");
    expect(html).toContain("grid grid-cols-3 divide-x divide-border");
    expect(html).toContain("pb-[calc(var(--app-mobile-bottom-nav-height,0px)+1.5rem+env(safe-area-inset-bottom,0px))]");
    expect(html).toContain("Due");
    expect(html).toContain("Total");
    expect(html).toContain("text-2xl font-semibold tracking-tight text-text-primary md:text-3xl");
    expect(html).toContain("from-surface-raised via-surface-canvas to-surface-canvas");
    expect(html.indexOf("Queue overview")).toBeLessThan(
      html.indexOf("Start sentence review"),
    );
    expect(html.indexOf("Review settings")).toBeLessThan(
      html.indexOf("Choose a review mode"),
    );
    expect(html).toContain(
      "/reading?source_id=epub%3Abook%3A0&amp;review_item_id=12&amp;review_mode=content_review",
    );
    expect(html).toContain("/review/podcast/44");
    expect(html).not.toContain("Recommended next review");
    expect(html).not.toContain("Start recommended review");
    expect(html).not.toContain("Most due");
    expect(html).not.toContain("bg-action-primary-bg text-text-inverse");
    expect(html).not.toContain("bg-status-success-fg text-text-inverse");
    expect(html).not.toContain("bg-status-info-fg text-text-inverse");
    expect(html).not.toContain("bg-action-primary-bg/10 text-action-primary-bg");
    expect(html).not.toContain("bg-status-success-fg/10 text-status-success-fg");
    expect(html).not.toContain("bg-status-info-fg/10 text-status-info-fg");
    expect(html).not.toContain("from-action-primary-bg/15");
    expect(html).not.toContain("from-status-success-fg/15");
    expect(html).not.toContain("from-status-info-fg/15");
    expect(html).not.toContain("hover:border-action-primary-bg/45");
    expect(html).not.toContain("hover:border-status-success-fg/45");
    expect(html).not.toContain("hover:border-status-info-fg/45");
    expect(html).not.toContain("hover:shadow-action-primary-bg/15");
    expect(html).not.toContain("hover:shadow-status-success-fg/15");
    expect(html).not.toContain("hover:shadow-status-info-fg/15");
    expect(html).not.toContain("md:text-5xl");
    expect(html).not.toContain("A compact view of what is ready");
    expect(html).not.toContain("bg-surface-canvas/55 p-3");
    expect(html).not.toContain("rounded-xl border border-border bg-surface-card/70");
    expect(html).not.toContain("rounded-xl px-2 py-2 text-sm");
    expect(html).not.toContain("divide-y divide-border lg:grid-cols-3");
    expect(html).not.toContain("pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]");
    expect(html).not.toContain("Sentence SM-2");
    expect(html).not.toContain("Preview");
    expect(html).not.toContain("Open Sentence Review");
    expect(html).not.toContain("?tab=");
    expect(html).toContain(
      "h-safe-viewport overflow-hidden bg-surface-canvas text-text-primary flex flex-col",
    );
  });
});
