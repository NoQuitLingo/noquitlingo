import { describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { renderToString } from "react-dom/server";

import ReviewHub from "./ReviewHub";

describe("ReviewHub", () => {
  it("honors the reading tab and renders the workspace navigator", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=reading"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: { dueCount: 2, items: [] },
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
            podcast: { dueCount: 0, totalCount: 0, items: [] },
          }}
        />
      </MemoryRouter>,
    );

    expect(html).not.toContain("Review Workspace");
    expect(html).toContain("Sentence Review");
    expect(html).toContain("Article Review");
    expect(html).toContain("Podcast Review");
    expect(html).toContain("Continue article review");
    expect(html).toContain("Review focus");
    expect(html).toContain("Ready");
    expect(html).toContain("Article");
    expect(html).toContain("Words");
    expect(html).toContain("Keep learning");
    expect(html).toContain("shrink-0 px-4");
    expect(html).toContain("Continue reading");
    expect(html).toContain("Browse podcasts");
    expect(html).toContain("View progress");
    expect(html).not.toContain("Review settings");
    expect(html).toContain("1 due");
    expect(html).toContain("/review?tab=sentence");
    expect(html).toContain("/review?tab=reading");
    expect(html).toContain(
      "/reading?source_id=epub%3Abook%3A0&amp;review_item_id=12&amp;review_mode=content_review",
    );
    expect(html).not.toContain("Choose a review mode");
    expect(html).not.toContain("Start sentence review");
    expect(html).not.toContain("Random Review");
  });

  it("shows one unified empty panel when all queues are empty", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=reading"]}>
        <ReviewHub showTopNav={false} initialData={{}} />
      </MemoryRouter>,
    );

    expect(html).toContain("No review items right now");
    expect(html).toContain("ALL CAUGHT UP");
    expect(html).toContain("QUEUE STATUS");
    expect(html).toContain("Next review window");
    expect(html).toContain("Keep learning");
    expect(html).toContain("shrink-0 px-4");
    expect(html).toContain("Continue reading");
    expect(html).toContain("Browse podcasts");
    expect(html).toContain("View progress");
    expect(html).toContain("Sentence Review");
    expect(html).toContain("Article Review");
    expect(html).toContain("Podcast Review");
    expect(html).not.toContain("Continue article review");
    expect(html).not.toContain("Random Review");
  });

  it("keeps an empty article active panel inside the review workspace", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=reading"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: { dueCount: 2, items: [] },
            reading: { dueCount: 0, totalCount: 4, items: [] },
            podcast: { dueCount: 1, totalCount: 1, items: [] },
          }}
        />
      </MemoryRouter>,
    );

    expect(html).toContain("Article queue is clear");
    expect(html).toContain("No article review item is due");
    expect(html).toContain("The next article will appear when its schedule is ready.");
    expect(html).toContain("Nothing due for this mode");
    expect(html).toContain("Review schedule");
    expect(html).toContain("Queue Status");
    expect(html).toContain("total enrolled");
    expect(html).toContain("Next item will appear here when it is due.");
    expect(html).toContain("Clear");
    expect(html).toContain("Learn");
    expect(html).toContain("Auto");
    expect(html).toContain("Open library");
    expect(html).toContain("href=\"/sources\"");
    expect(html).toContain("Keep learning");
    expect(html).toContain("Continue reading");
    expect(html).toContain("Browse podcasts");
    expect(html).toContain("View progress");
    expect(html).not.toContain("Stay in Article review");
    expect(html).not.toContain("Review settings");
  });

  it("keeps an empty podcast active panel inside the review workspace", () => {
    const html = renderToString(
      <MemoryRouter initialEntries={["/review?tab=podcast"]}>
        <ReviewHub
          showTopNav={false}
          initialData={{
            sentence: { dueCount: 2, items: [] },
            reading: { dueCount: 1, totalCount: 1, items: [] },
            podcast: { dueCount: 0, totalCount: 3, items: [] },
          }}
        />
      </MemoryRouter>,
    );

    expect(html).toContain("Podcast queue is clear");
    expect(html).toContain("No podcast episode is due");
    expect(html).toContain("Open podcasts");
    expect(html).toContain("href=\"/podcast\"");
    expect(html).toContain("Nothing due for this mode");
    expect(html).toContain("Review schedule");
    expect(html).toContain("Queue Status");
    expect(html).toContain("total enrolled");
    expect(html).toContain("Keep learning");
    expect(html).toContain("Continue reading");
    expect(html).toContain("Browse podcasts");
    expect(html).toContain("View progress");
    expect(html).not.toContain("Stay in Podcast review");
    expect(html).not.toContain("Review settings");
  });
});
