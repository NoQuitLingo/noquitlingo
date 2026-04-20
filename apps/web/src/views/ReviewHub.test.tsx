import { describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { renderToString } from "react-dom/server";

import ReviewHub from "./ReviewHub";

describe("ReviewHub", () => {
  it("renders segmented tabs and links reading queue rows into review mode", () => {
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
              dueCount: 0,
              totalCount: 0,
              items: [],
            },
          }}
        />
      </MemoryRouter>,
    );

    expect(html).toContain("Sentence");
    expect(html).toContain("Reading");
    expect(html).toContain("Podcast");
    expect(html).toContain("Chapter 1");
    expect(html).toContain(
      "/reading?source_id=epub%3Abook%3A0&amp;review_item_id=12&amp;review_mode=content_review",
    );
    expect(html).toContain(
      "h-safe-viewport overflow-hidden bg-bg-base text-text-primary flex flex-col",
    );
  });
});
